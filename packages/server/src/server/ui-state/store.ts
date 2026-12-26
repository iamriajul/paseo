import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  UiStateRecordSchema,
  type UiStateNamespace,
  type UiStateRecord,
} from "@getpaseo/protocol/ui-state/schemas";
import { writeJsonFileAtomic } from "../atomic-file.js";
import { sanitizeUiStateKey } from "./keys.js";

export interface UiStateListEntry {
  key: string;
  record: UiStateRecord;
}

/** What the host holds for a key: a draft, or the mark a clear left behind. */
export interface UiStateEntry {
  /** Null when the draft was cleared. */
  record: UiStateRecord | null;
  /** The edit or clear in host time. */
  updatedAt: string;
}

export interface UiStateWriteResult {
  applied: boolean;
  /** What the host holds after the write; null when it never held anything for the key. */
  entry: UiStateEntry | null;
}

const StoredUiStateFileSchema = z.object({
  key: z.string().min(1),
  record: UiStateRecordSchema,
});

/**
 * A device can stay offline for days with an unsent draft the user has since sent elsewhere. The
 * mark a clear leaves is what stops that device from bringing the draft back.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const CLEARED_MARK_TTL_MS = 30 * DAY_MS;

/** When the user made an edit, in terms no device clock can distort. */
interface EditOrder {
  ageMs?: number;
  baseUpdatedAt?: string;
}

export class UiStateStore {
  private queue: Promise<void> = Promise.resolve();
  private readonly prunedAt = new Map<UiStateNamespace, number>();

  constructor(
    private readonly paseoHome: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Runs behind pending writes, so an answer never carries a record a sent push already replaced. */
  async getEntry(input: {
    namespace: UiStateNamespace;
    key: string;
  }): Promise<UiStateEntry | null> {
    return this.enqueue(() => this.readEntry(input));
  }

  async get(input: { namespace: UiStateNamespace; key: string }): Promise<UiStateRecord | null> {
    return (await this.getEntry(input))?.record ?? null;
  }

  /** Milliseconds since the edit, for a device to place it on its own clock. */
  ageMs(entry: UiStateEntry): number {
    return Math.max(0, this.now() - Date.parse(entry.updatedAt));
  }

  async upsert(
    input: { namespace: UiStateNamespace; key: string; record: UiStateRecord } & EditOrder,
  ): Promise<UiStateWriteResult> {
    return this.enqueue(async () => {
      const existing = await this.readEntry(input);
      const updatedAt = this.stampEdit(existing, input);
      if (!updatedAt) {
        return { applied: false, entry: existing };
      }
      const record = UiStateRecordSchema.parse({ ...input.record, updatedAt });
      await this.write(input, record);
      return { applied: true, entry: { record, updatedAt } };
    });
  }

  async clear(
    input: { namespace: UiStateNamespace; key: string } & EditOrder,
  ): Promise<UiStateWriteResult> {
    return this.enqueue(async () => {
      const existing = await this.readEntry(input);
      if (!existing) {
        return { applied: true, entry: null };
      }
      const updatedAt = this.stampEdit(existing, input);
      if (!updatedAt) {
        return { applied: false, entry: existing };
      }
      await this.pruneClearedMarks(input.namespace);
      await this.write(input, { lifecycle: "abandoned", updatedAt });
      return { applied: true, entry: { record: null, updatedAt } };
    });
  }

  async list(input: {
    namespace: UiStateNamespace;
    keyPrefix?: string;
  }): Promise<UiStateListEntry[]> {
    const prefix = input.keyPrefix ?? "";
    const files = await this.readFiles(input.namespace);
    return files
      .filter(({ key, record }) => !isClearedMark(record) && key.startsWith(prefix))
      .map(({ key, record }) => ({ key, record }))
      .sort((left, right) => left.key.localeCompare(right.key));
  }

  /**
   * Places an edit in host time, or returns null when the host already holds a newer one. The
   * sender's own timestamp is ignored: a device whose clock is ahead would win with older text.
   * A sender that gives no age predates the field and sends each edit as the user makes it.
   */
  private stampEdit(existing: UiStateEntry | null, order: EditOrder): string | null {
    const now = this.now();
    const edited = now - Math.max(0, order.ageMs ?? 0);
    if (!existing) {
      return new Date(edited).toISOString();
    }
    // Records written before the host stamped them can carry a time that has not come yet.
    const held = Math.min(Date.parse(existing.updatedAt), now);
    if (held > edited && order.baseUpdatedAt !== existing.updatedAt) {
      return null;
    }
    // A stamp names one version of the draft, so two edits never share it.
    return new Date(Math.max(edited, held + 1)).toISOString();
  }

  private async readEntry(input: {
    namespace: UiStateNamespace;
    key: string;
  }): Promise<UiStateEntry | null> {
    try {
      const raw = JSON.parse(await readFile(this.filePath(input.namespace, input.key), "utf8"));
      const { record } = StoredUiStateFileSchema.parse(raw);
      return {
        record: isClearedMark(record) ? null : record,
        updatedAt: record.updatedAt,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  private async write(
    input: { namespace: UiStateNamespace; key: string },
    record: UiStateRecord,
  ): Promise<void> {
    await mkdir(this.dir(input.namespace), { recursive: true });
    await writeJsonFileAtomic(this.filePath(input.namespace, input.key), {
      key: input.key,
      record,
    });
  }

  private async readFiles(
    namespace: UiStateNamespace,
  ): Promise<Array<{ filePath: string; key: string; record: UiStateRecord }>> {
    const dir = this.dir(namespace);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }

    const files: Array<{ filePath: string; key: string; record: UiStateRecord }> = [];
    for (const name of names) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const filePath = join(dir, name);
      try {
        const raw = JSON.parse(await readFile(filePath, "utf8"));
        files.push({ filePath, ...StoredUiStateFileSchema.parse(raw) });
      } catch {
        // Skip corrupt files rather than failing the whole list.
      }
    }
    return files;
  }

  private async pruneClearedMarks(namespace: UiStateNamespace): Promise<void> {
    const now = this.now();
    if (now - (this.prunedAt.get(namespace) ?? 0) < DAY_MS) {
      return;
    }
    this.prunedAt.set(namespace, now);
    const expiredBefore = now - CLEARED_MARK_TTL_MS;
    for (const { filePath, record } of await this.readFiles(namespace)) {
      if (isClearedMark(record) && Date.parse(record.updatedAt) < expiredBefore) {
        await rm(filePath, { force: true });
      }
    }
  }

  private dir(namespace: UiStateNamespace): string {
    return join(this.paseoHome, "ui-state", namespace);
  }

  private filePath(namespace: UiStateNamespace, key: string): string {
    return join(this.dir(namespace), `${sanitizeUiStateKey(key)}.json`);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

function isClearedMark(record: UiStateRecord): boolean {
  return record.lifecycle === "abandoned";
}
