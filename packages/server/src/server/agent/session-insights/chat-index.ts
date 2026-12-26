import type { DatabaseSync } from "node:sqlite";
import { isCacheWarmPrompt } from "@getpaseo/protocol/agent-cache-warm";
import type { SessionActionKind } from "@getpaseo/protocol/session-insights";

/** One stored chat row, cut down to what insights count. */
export interface ChatEvent {
  seq: number;
  atMs: number;
  kind: SessionActionKind | "message" | "compaction";
  /** Characters the row stores, a stand-in for how much context it took. */
  size: number;
  failed?: boolean;
  /** Compactions only. */
  trigger?: "manual" | "auto";
  preTokens?: number;
}

/** Rows read at once. Between chunks the worker can answer another request. */
const CHUNK_ROWS = 2_000;
/** A running tool call is rewritten when it finishes, so a refresh reads this many rows again. */
const REREAD_SEQS = 1_000;
/** What a row stores around its own content: ids, sequence numbers, timestamps. */
const ROW_OVERHEAD_CHARS = 250;
const LABEL_MAX_CHARS = 140;

const ACTION_BY_DETAIL: Record<string, SessionActionKind> = {
  shell: "commands",
  edit: "edits",
  write: "edits",
  read: "reads",
  search: "reads",
  fetch: "reads",
};

const EVENT_COLUMNS =
  "seq_start AS seq, item_type AS type, length(row) AS size, " +
  "json_extract(row, '$.timestamp', '$.item.detail.type', '$.item.status', " +
  "'$.item.agentMessage.event', '$.item.metadata.synthetic', '$.item.trigger', " +
  "'$.item.preTokens') AS facts, " +
  "CASE item_type WHEN 'user_message' THEN substr(json_extract(row, '$.item.text'), 1, 200) END " +
  "AS prompt";
const EVENT_TYPES = "item_type IN ('tool_call', 'user_message', 'compaction')";

interface EventRecord {
  seq: number;
  type: string;
  size: number;
  facts: string;
  prompt: string | null;
}

function toEvent(record: EventRecord): ChatEvent | null {
  const [timestamp, detail, status, agentEvent, synthetic, trigger, preTokens] = JSON.parse(
    record.facts,
  ) as [string, string | null, string | null, string | null, boolean | null, string | null, number];
  const base = {
    seq: record.seq,
    atMs: Date.parse(timestamp),
    size: Math.max(0, record.size - ROW_OVERHEAD_CHARS),
  };
  if (!Number.isFinite(base.atMs)) return null;
  if (record.type === "compaction") {
    if (status !== "completed") return null;
    return {
      ...base,
      kind: "compaction",
      trigger: trigger === "manual" ? "manual" : "auto",
      ...(preTokens ? { preTokens } : {}),
    };
  }
  if (record.type === "user_message") {
    // A warm-up sent as a turn, from before warm-ups went through a fork.
    return isCacheWarmPrompt(record.prompt) ? null : { ...base, kind: "message" };
  }
  // Messages from other agents and task notices are stored as tool rows, but no tool ran.
  if (agentEvent || synthetic) return { ...base, kind: "message" };
  return {
    ...base,
    kind: ACTION_BY_DETAIL[detail ?? ""] ?? "other",
    ...(status === "failed" ? { failed: true } : {}),
  };
}

/**
 * The tool calls, messages and compactions of one agent's stored chat. It is read newest first in
 * chunks, so the recent part of a chat with a hundred thousand rows shows while the rest is still
 * being read. Rows a rewind retired count: that work happened and used context.
 */
export class ChatIndex {
  private events = new Map<number, ChatEvent>();
  private sorted: ChatEvent[] | null = null;
  private scope: { id: number; epoch: string } | null = null;
  private startMs: number | null = null;
  private lowestSeq = Number.POSITIVE_INFINITY;
  private highestSeq = 0;
  private complete = false;

  constructor(
    private readonly database: DatabaseSync,
    private readonly agentId: string,
  ) {}

  /** Takes in rows stored since the last refresh, and starts over when the history was replaced. */
  refresh(): void {
    const scope = this.database
      .prepare("SELECT id, epoch FROM timeline_scopes WHERE agent_id = ? AND subagent_id IS NULL")
      .get(this.agentId) as { id: number; epoch: string } | undefined;
    if (scope?.id !== this.scope?.id || scope?.epoch !== this.scope?.epoch) {
      this.events.clear();
      this.sorted = null;
      this.lowestSeq = Number.POSITIVE_INFINITY;
      this.highestSeq = 0;
      this.complete = false;
      this.startMs = null;
      this.scope = scope ?? null;
    }
    if (!scope) {
      this.complete = true;
      return;
    }
    if (this.startMs === null) {
      const first = this.database
        .prepare(
          "SELECT json_extract(row, '$.timestamp') AS at FROM timeline_rows " +
            "WHERE scope_id = ? ORDER BY seq_start LIMIT 1",
        )
        .get(scope.id) as { at: string } | undefined;
      this.startMs = first ? Date.parse(first.at) : null;
    }
    if (this.highestSeq === 0) {
      // Nothing was stored at the last look, so what is there now is all unread.
      this.complete = false;
      return;
    }
    const from = Math.max(this.lowestSeq, this.highestSeq - REREAD_SEQS);
    this.take(
      this.database
        .prepare(
          `SELECT ${EVENT_COLUMNS} FROM timeline_rows WHERE scope_id = ? AND seq_start >= ? AND ${EVENT_TYPES}`,
        )
        .all(scope.id, from) as unknown as EventRecord[],
    );
  }

  /** Reads the next older chunk. False when there is nothing older. */
  readOlder(): boolean {
    if (this.complete || !this.scope) return false;
    const before = Number.isFinite(this.lowestSeq) ? this.lowestSeq : Number.MAX_SAFE_INTEGER;
    const records = this.database
      .prepare(
        `SELECT ${EVENT_COLUMNS} FROM timeline_rows WHERE scope_id = ? AND seq_start < ? AND ${EVENT_TYPES} ` +
          "ORDER BY seq_start DESC LIMIT ?",
      )
      .all(this.scope.id, before, CHUNK_ROWS) as unknown as EventRecord[];
    this.take(records);
    this.complete = records.length < CHUNK_ROWS;
    return !this.complete;
  }

  private take(records: readonly EventRecord[]): void {
    for (const record of records) {
      this.lowestSeq = Math.min(this.lowestSeq, record.seq);
      this.highestSeq = Math.max(this.highestSeq, record.seq);
      const event = toEvent(record);
      if (event) this.events.set(record.seq, event);
    }
    if (records.length > 0) this.sorted = null;
  }

  /** What was read so far, by time. `readFromMs` is null once the whole chat was read. */
  snapshot(): { startMs: number | null; events: readonly ChatEvent[]; readFromMs: number | null } {
    this.sorted ??= [...this.events.values()].sort((a, b) => a.atMs - b.atMs);
    return {
      startMs: this.startMs,
      events: this.sorted,
      readFromMs: this.complete ? null : (this.sorted[0]?.atMs ?? null),
    };
  }

  /** "Bash: npm run build", or the start of a message. */
  label(event: ChatEvent): string | undefined {
    if (!this.scope) return undefined;
    const record = this.database
      .prepare(
        "SELECT json_extract(row, '$.item.name', '$.item.detail.command', " +
          "'$.item.detail.filePath', '$.item.detail.query', '$.item.detail.url', " +
          "'$.item.detail.label', '$.item.text', '$.item.agentMessage.text') AS facts " +
          "FROM timeline_rows WHERE scope_id = ? AND seq_start = ?",
      )
      .get(this.scope.id, event.seq) as { facts: string } | undefined;
    if (!record) return undefined;
    const [name, command, filePath, query, url, detail, text, agentText] = JSON.parse(
      record.facts,
    ) as (string | null)[];
    if (event.kind === "message") return firstLine(text ?? agentText ?? detail);
    const what = firstLine(command ?? filePath ?? query ?? url ?? detail);
    const tool = (name ?? "").replace(/^mcp__/, "").replaceAll("__", " · ");
    return what ? `${tool}: ${what}`.slice(0, LABEL_MAX_CHARS) : tool || undefined;
  }
}

/** The first line with words on it; a line that opens a markup wrapper says nothing. */
function firstLine(text: string | null | undefined): string | undefined {
  const line = text
    ?.slice(0, 4_000)
    .split("\n")
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate !== "" && !candidate.startsWith("<"));
  return line?.slice(0, LABEL_MAX_CHARS);
}
