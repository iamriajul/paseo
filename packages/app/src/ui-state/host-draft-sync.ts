const PUSH_DEBOUNCE_MS = 300;
const RETRY_MS = 30_000;

export type WireAttachment = Record<string, unknown>;

/** The part of a draft that follows the user. Null stands for an empty or sent draft. */
export type SharedDraft = { text: string; attachments: WireAttachment[] } | null;

export interface DraftSnapshot {
  draft: SharedDraft;
  /** When the user last edited it, on this device's clock. Zero when they never have. */
  editedAt: number;
}

/** Where a synced draft lives on this device. */
export interface LocalDraftPort {
  /** Leaves out whatever cannot be sent from another device. */
  read(): DraftSnapshot;
  /** Cheap enough to ask on every keystroke. */
  isEmpty(): boolean;
  /** Replaces the shared part and keeps the rest. */
  apply(input: { draft: SharedDraft; editedAt: number; includesAttachments: boolean }): void;
  subscribe(listener: () => void): () => void;
}

interface UiStateAnswer {
  error: string | null;
  record: { text?: string; attachments?: WireAttachment[]; updatedAt: string } | null;
  updatedAt?: string;
  ageMs?: number;
}

export interface UiStateUpdate {
  type: string;
  namespace?: string;
  key?: string;
  record?: { text?: string; attachments?: WireAttachment[]; updatedAt: string } | null;
  updatedAt?: string;
  ageMs?: number;
}

interface EditOrder {
  updatedAt: string;
  ageMs: number;
  baseUpdatedAt?: string;
}

export interface HostDraftClient {
  getUiState(input: { namespace: "composer"; key: string }): Promise<UiStateAnswer>;
  upsertUiState(
    input: {
      namespace: "composer";
      key: string;
      record: {
        text: string;
        attachments: WireAttachment[];
        lifecycle: "active";
        updatedAt: string;
      };
    } & Omit<EditOrder, "updatedAt">,
  ): Promise<UiStateAnswer & { applied: boolean }>;
  clearUiState(
    input: { namespace: "composer"; key: string } & EditOrder,
  ): Promise<{ error: string | null; applied: boolean; updatedAt?: string }>;
  on(type: "ui_state.updated", handler: (message: UiStateUpdate) => void): () => void;
}

/** Offers the user the draft another device's newer edit replaced. */
export type SupersededDraftHandler = (restore: () => void) => void;

interface HostVersion {
  draft: SharedDraft;
  /** Names this version on the host. */
  stamp: string;
  /** The edit placed on this device's clock. */
  editedAt: number;
  /** False when an app that keeps attachments to itself wrote it. */
  includesAttachments: boolean;
}

interface Connection {
  client: HostDraftClient;
  onSuperseded: SupersededDraftHandler;
}

/**
 * Keeps one draft the same on every device.
 *
 * A device writes only after it has read the host, and only when its draft differs from the version
 * it last agreed on with the host. So opening the app never overwrites a draft. A draft with no
 * unsent edit always takes the host's version, without comparing times. Times decide only between
 * an unsent edit here and an unseen edit elsewhere, and both are measured as an age.
 */
export class HostDraftSync {
  private readonly createdAt: number;
  private connections: Connection[] = [];
  private closeConnection: (() => void) | null = null;
  private generation = 0;
  private hasReadHost = false;
  private hostStamp: string | null = null;
  /** The draft both sides last agreed on; undefined until this device first agrees with the host. */
  private agreed: string | undefined;
  private isSending = false;
  /** A draft whose save the host never answered. It may have arrived all the same. */
  private unanswered: string | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly wireKey: string,
    private readonly port: LocalDraftPort,
    private readonly now: () => number = Date.now,
  ) {
    this.createdAt = now();
  }

  /** Starts following the host. The promise settles once the host's draft is applied or unreadable. */
  connect(connection: Connection): { ready: Promise<void>; disconnect: () => void } {
    const isNewClient = this.client !== connection.client;
    this.connections = [...this.connections, connection];
    if (isNewClient) this.open(connection.client);
    return {
      ready: this.refresh(),
      disconnect: () => {
        // An edit still waiting for its debounce would otherwise stay on this device until the
        // composer is opened again.
        if (this.connections.length === 1) void this.push();
        const wasClient = this.client;
        this.connections = this.connections.filter((other) => other !== connection);
        if (!this.client) this.close();
        else if (this.client !== wasClient) this.open(this.client);
      },
    };
  }

  /** Reads the host again, for a device that may have missed updates while it was in the background. */
  async refresh(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.generation += 1;
    const generation = this.generation;
    const askedAt = this.now();
    this.hasReadHost = false;
    try {
      const answer = await client.getUiState({ namespace: "composer", key: this.wireKey });
      if (generation !== this.generation) return;
      if (answer.error) throw new Error(answer.error);
      this.hasReadHost = true;
      const version = this.readVersion(answer);
      if (version) this.receive(version, { askedAt });
      else this.receiveNothing();
    } catch (error) {
      if (generation !== this.generation) return;
      console.warn("[ui-state] reading the saved draft failed", error);
      this.scheduleRetry();
    }
  }

  private get client(): HostDraftClient | null {
    return this.connections.at(-1)?.client ?? null;
  }

  private open(client: HostDraftClient): void {
    this.close();
    const stopPushes = client.on("ui_state.updated", (message) => {
      if (message.namespace !== "composer" || message.key !== this.wireKey) return;
      const version = this.readVersion({ ...message, record: message.record ?? null });
      if (version) this.receive(version);
    });
    const stopEdits = this.port.subscribe(() => this.schedulePush());
    this.closeConnection = () => {
      stopPushes();
      stopEdits();
    };
  }

  private close(): void {
    this.closeConnection?.();
    this.closeConnection = null;
    this.generation += 1;
    this.hasReadHost = false;
    this.cancelTimers();
  }

  private receive(
    version: HostVersion,
    context: { askedAt?: number; rejected?: string } = {},
  ): void {
    if (version.stamp === this.hostStamp) {
      this.schedulePush();
      return;
    }
    const local = this.port.read();
    const localDraft = serialize(local.draft);
    const hasUnsentEdit =
      this.agreed === undefined ? local.editedAt > 0 : localDraft !== this.agreed;
    const incoming = this.completeDraft(version, local.draft);
    const incomingDraft = serialize(incoming);
    const isOwnUnansweredSave = incomingDraft === this.unanswered;
    const isFirstAgreement = this.agreed === undefined;
    this.hostStamp = version.stamp;
    this.agreed = serialize(version.draft);

    if (incomingDraft === localDraft || isOwnUnansweredSave) {
      this.schedulePush();
      return;
    }

    const isRejected = context.rejected === localDraft;
    const editedAfterAsking = context.askedAt !== undefined && local.editedAt >= context.askedAt;
    if (hasUnsentEdit && !isRejected && (editedAfterAsking || local.editedAt > version.editedAt)) {
      // An emptied composer was sent or cleared on purpose, so there is nothing to offer.
      if (local.draft && (editedAfterAsking || !isFirstAgreement)) {
        this.offerSuperseded(incoming, local.draft);
      }
      this.schedulePush();
      return;
    }

    this.port.apply({
      draft: incoming,
      editedAt: version.editedAt,
      includesAttachments: version.includesAttachments,
    });
    // Before the first agreement an older local draft is most likely a copy of an earlier version.
    if (hasUnsentEdit && !isFirstAgreement) this.offerSuperseded(local.draft, incoming);
    this.schedulePush();
  }

  /** The host has never had this draft, or predates remembering that it was cleared. */
  private receiveNothing(): void {
    const local = this.port.read();
    const localDraft = serialize(local.draft);
    if (this.agreed === undefined) {
      // A draft from before this session may have been sent from another device since.
      this.agreed = local.editedAt < this.createdAt ? localDraft : EMPTY;
    } else if (this.hostStamp !== null) {
      const isUnedited = localDraft === this.agreed;
      this.hostStamp = null;
      this.agreed = EMPTY;
      if (isUnedited && local.draft) {
        this.port.apply({ draft: null, editedAt: this.now(), includesAttachments: true });
      }
    }
    this.schedulePush();
  }

  /**
   * An older app saves its text without saying it has attachments. Its empty text then means only
   * that the text is empty there, which is no reason to empty this composer.
   */
  private completeDraft(version: HostVersion, local: SharedDraft): SharedDraft {
    if (version.includesAttachments || !local) return version.draft;
    if (!version.draft) return local;
    return { text: version.draft.text, attachments: local.attachments };
  }

  private offerSuperseded(loser: SharedDraft, winner: SharedDraft): void {
    if (!loser || isContained(loser, winner)) return;
    this.connections.at(-1)?.onSuperseded(() => {
      this.port.apply({ draft: loser, editedAt: this.now(), includesAttachments: true });
      this.schedulePush();
    });
  }

  private schedulePush(): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = null;
    if (!this.client || !this.hasReadHost || this.isSending) return;
    // Sending a message must clear the other devices even if the app closes right after.
    const delay = this.port.isEmpty() ? 0 : PUSH_DEBOUNCE_MS;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      void this.push();
    }, delay);
  }

  private async push(): Promise<void> {
    const client = this.client;
    if (!client || !this.hasReadHost || this.isSending) return;
    const local = this.port.read();
    const draft = serialize(local.draft);
    if (draft === this.agreed) return;

    this.isSending = true;
    this.unanswered = draft;
    try {
      await this.send(client, local, draft);
      this.unanswered = null;
    } catch (error) {
      console.warn("[ui-state] saving the draft failed", error);
      if (this.client === client) {
        this.hasReadHost = false;
        this.scheduleRetry();
      }
    } finally {
      this.isSending = false;
      this.schedulePush();
    }
  }

  private async send(client: HostDraftClient, local: DraftSnapshot, draft: string): Promise<void> {
    const order = this.orderEdit(local.editedAt);
    const target = { namespace: "composer" as const, key: this.wireKey };
    if (!local.draft) {
      const result = await client.clearUiState({ ...target, ...order });
      if (result.error) throw new Error(result.error);
      if (result.applied) this.agree(draft, result.updatedAt ?? order.updatedAt);
      else await this.refresh();
      return;
    }
    const { updatedAt, ...rest } = order;
    const result = await client.upsertUiState({
      ...target,
      ...rest,
      record: { ...local.draft, lifecycle: "active", updatedAt },
    });
    if (result.error) throw new Error(result.error);
    if (result.applied) {
      this.agree(draft, result.updatedAt ?? result.record?.updatedAt ?? updatedAt);
      return;
    }
    const version = this.readVersion(result);
    if (version) this.receive(version, { rejected: draft });
  }

  private agree(draft: string, stamp: string): void {
    this.agreed = draft;
    this.hostStamp = stamp;
  }

  /**
   * `updatedAt` is for hosts that compare the senders' clocks. It always follows the version this
   * device last saw, so an edit made after reading that version wins even where a clock is ahead.
   */
  private orderEdit(editedAt: number): EditOrder {
    const now = this.now();
    const seen = this.hostStamp ? Date.parse(this.hostStamp) + 1 : 0;
    return {
      updatedAt: new Date(Math.max(now, seen)).toISOString(),
      ageMs: Math.max(0, now - editedAt),
      ...(this.hostStamp ? { baseUpdatedAt: this.hostStamp } : {}),
    };
  }

  private readVersion(answer: Omit<UiStateAnswer, "error">): HostVersion | null {
    const stamp = answer.record?.updatedAt ?? answer.updatedAt;
    if (!stamp) return null;
    const now = this.now();
    const editedAt =
      answer.ageMs === undefined ? Math.min(Date.parse(stamp), now) : now - answer.ageMs;
    const text = answer.record?.text ?? "";
    const attachments = answer.record?.attachments;
    const isEmpty = text.length === 0 && (attachments?.length ?? 0) === 0;
    return {
      draft: isEmpty ? null : { text, attachments: attachments ?? [] },
      stamp,
      editedAt,
      includesAttachments: answer.record === null || attachments !== undefined,
    };
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.refresh();
    }, RETRY_MS);
  }

  private cancelTimers(): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.pushTimer = null;
    this.retryTimer = null;
  }
}

function isContained(loser: NonNullable<SharedDraft>, winner: SharedDraft): boolean {
  const kept = new Set((winner?.attachments ?? []).map((attachment) => canonicalJson(attachment)));
  return (
    (winner?.text ?? "").includes(loser.text.trim()) &&
    loser.attachments.every((attachment) => kept.has(canonicalJson(attachment)))
  );
}

const EMPTY = "null";

function serialize(draft: SharedDraft): string {
  return canonicalJson(draft);
}

/** Key order is an accident of who built the object, and must not read as an edit. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)))
      : entry,
  );
}
