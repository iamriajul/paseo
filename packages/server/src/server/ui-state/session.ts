import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { UiStateNamespace } from "@getpaseo/protocol/ui-state/schemas";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { UiStateEntry, UiStateStore } from "./store.js";

interface UiStateSessionHost {
  emit: (message: SessionOutboundMessage) => void;
  /** Broadcast to other connected sessions (not this one). */
  broadcast: (message: SessionOutboundMessage) => void;
}

export class UiStateSession {
  constructor(
    private readonly options: {
      host: UiStateSessionHost;
      store: UiStateStore;
    },
  ) {}

  async handleGet(
    request: Extract<SessionInboundMessage, { type: "ui_state.get.request" }>,
  ): Promise<void> {
    try {
      const entry = await this.options.store.getEntry({
        namespace: request.namespace,
        key: request.key,
      });
      this.options.host.emit({
        type: "ui_state.get.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          key: request.key,
          record: entry?.record ?? null,
          ...this.describeAge(entry),
          error: null,
        },
      });
    } catch (error) {
      this.options.host.emit({
        type: "ui_state.get.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          key: request.key,
          record: null,
          error: getErrorMessage(error),
        },
      });
    }
  }

  async handleUpsert(
    request: Extract<SessionInboundMessage, { type: "ui_state.upsert.request" }>,
  ): Promise<void> {
    try {
      const result = await this.options.store.upsert({
        namespace: request.namespace,
        key: request.key,
        record: request.record,
        ageMs: request.ageMs,
        baseUpdatedAt: request.baseUpdatedAt,
      });
      this.options.host.emit({
        type: "ui_state.upsert.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          key: request.key,
          applied: result.applied,
          record: result.entry?.record ?? null,
          ...this.describeAge(result.entry),
          error: null,
        },
      });
      if (result.applied && result.entry) {
        this.broadcastEntry(request, result.entry);
      }
    } catch (error) {
      this.options.host.emit({
        type: "ui_state.upsert.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          key: request.key,
          applied: false,
          record: null,
          error: getErrorMessage(error),
        },
      });
    }
  }

  async handleClear(
    request: Extract<SessionInboundMessage, { type: "ui_state.clear.request" }>,
  ): Promise<void> {
    try {
      const result = await this.options.store.clear({
        namespace: request.namespace,
        key: request.key,
        ageMs: request.ageMs,
        baseUpdatedAt: request.baseUpdatedAt,
      });
      this.options.host.emit({
        type: "ui_state.clear.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          key: request.key,
          applied: result.applied,
          ...(result.entry ? { updatedAt: result.entry.updatedAt } : {}),
          error: null,
        },
      });
      // A clear of a key the host never held changes nothing for anyone else.
      if (result.applied && result.entry) {
        this.broadcastEntry(request, result.entry);
      }
    } catch (error) {
      this.options.host.emit({
        type: "ui_state.clear.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          key: request.key,
          applied: false,
          error: getErrorMessage(error),
        },
      });
    }
  }

  async handleList(
    request: Extract<SessionInboundMessage, { type: "ui_state.list.request" }>,
  ): Promise<void> {
    try {
      const entries = await this.options.store.list({
        namespace: request.namespace,
        keyPrefix: request.keyPrefix,
      });
      this.options.host.emit({
        type: "ui_state.list.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          entries,
          error: null,
        },
      });
    } catch (error) {
      this.options.host.emit({
        type: "ui_state.list.response",
        payload: {
          requestId: request.requestId,
          namespace: request.namespace,
          entries: [],
          error: getErrorMessage(error),
        },
      });
    }
  }

  private broadcastEntry(
    request: { namespace: UiStateNamespace; key: string },
    entry: UiStateEntry,
  ): void {
    this.options.host.broadcast({
      type: "ui_state.updated",
      namespace: request.namespace,
      key: request.key,
      record: entry.record,
      updatedAt: entry.updatedAt,
      ageMs: this.options.store.ageMs(entry),
    });
  }

  private describeAge(entry: UiStateEntry | null): { ageMs?: number; updatedAt?: string } {
    if (!entry) {
      return {};
    }
    return { ageMs: this.options.store.ageMs(entry), updatedAt: entry.updatedAt };
  }
}
