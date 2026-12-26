import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostDraftSync,
  type HostDraftClient,
  type LocalDraftPort,
  type SharedDraft,
  type UiStateUpdate,
} from "./host-draft-sync";

const START = Date.parse("2026-12-26T10:00:00.000Z");
const MINUTE = 60_000;
const QUOTE = { kind: "quote", quote: { id: "q1", text: "quoted" } };

type Upsert = Parameters<HostDraftClient["upsertUiState"]>[0];

/** One daemon with one draft. It orders edits as `ui-state/store.ts` does on the real one. */
class FakeHost {
  held: {
    record: { text?: string; attachments?: Record<string, unknown>[]; updatedAt: string } | null;
    updatedAt: string;
  } | null = null;
  readonly saves: Array<string | null> = [];
  private listeners = new Set<{ owner: object; handler: (message: UiStateUpdate) => void }>();

  /** `legacy` answers as a daemon from before edit ages did: it compares the senders' clocks. */
  constructor(private readonly legacy = false) {}

  private stamp(input: { updatedAt: string; ageMs?: number; baseUpdatedAt?: string }) {
    if (this.legacy) {
      return this.held && this.held.updatedAt > input.updatedAt ? null : input.updatedAt;
    }
    const edited = Date.now() - (input.ageMs ?? 0);
    const held = this.held ? Date.parse(this.held.updatedAt) : 0;
    if (held > edited && input.baseUpdatedAt !== this.held?.updatedAt) return null;
    return new Date(Math.max(edited, held + 1)).toISOString();
  }

  private age(updatedAt: string) {
    return this.legacy ? {} : { ageMs: Date.now() - Date.parse(updatedAt), updatedAt };
  }

  /** What an app that knows nothing of attachments or edit ages sends. */
  saveFromOlderApp(text: string) {
    this.write({}, { text }, { updatedAt: new Date().toISOString() });
  }

  private write(
    owner: object,
    record: { text?: string; attachments?: Record<string, unknown>[] } | null,
    order: { updatedAt: string; ageMs?: number; baseUpdatedAt?: string },
  ): boolean {
    const updatedAt = this.stamp(order);
    if (!updatedAt) return false;
    this.saves.push(record ? (record.text ?? "") : null);
    this.held =
      this.legacy && !record ? null : { record: record && { ...record, updatedAt }, updatedAt };
    const message = {
      type: "ui_state.updated",
      namespace: "composer",
      key: "agent:a",
      record: record && { ...record, updatedAt },
      updatedAt,
      ...this.age(updatedAt),
    };
    for (const listener of this.listeners) {
      if (listener.owner !== owner) listener.handler(structuredClone(message));
    }
    return true;
  }

  connect(options: { losesAnswers?: boolean } = {}): HostDraftClient {
    const owner = {};
    const answer = () => ({
      error: null,
      record: structuredClone(this.held?.record ?? null),
      ...(this.held ? this.age(this.held.updatedAt) : {}),
    });
    return {
      getUiState: async () => answer(),
      upsertUiState: async (input: Upsert) => {
        const applied = this.write(owner, input.record, {
          ...input,
          updatedAt: input.record.updatedAt,
        });
        if (options.losesAnswers) throw new Error("connection lost");
        return { applied, ...answer() };
      },
      clearUiState: async (input) => {
        const applied = this.write(owner, null, input);
        return { error: null, applied, ...(this.held && this.age(this.held.updatedAt)) };
      },
      on: (_type, handler) => {
        const listener = { owner, handler };
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
  }
}

/** A device whose clock may be wrong by `clockOffset`. */
class Device {
  draft: SharedDraft = null;
  editedAt = 0;
  readonly offers: Array<() => void> = [];
  readonly sync: HostDraftSync;
  private listeners = new Set<() => void>();
  private disconnect: (() => void) | null = null;

  constructor(
    private readonly host: FakeHost,
    private readonly clockOffset = 0,
    saved?: { draft: SharedDraft; editedAgoMs: number },
  ) {
    if (saved) {
      this.draft = saved.draft;
      this.editedAt = this.now() - saved.editedAgoMs;
    }
    const port: LocalDraftPort = {
      read: () => ({ draft: this.draft, editedAt: this.editedAt }),
      isEmpty: () => this.draft === null,
      apply: ({ draft, editedAt }) => this.set(draft, editedAt),
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
    this.sync = new HostDraftSync("agent:a", port, () => this.now());
  }

  private now() {
    return Date.now() + this.clockOffset;
  }

  private set(draft: SharedDraft, editedAt: number) {
    this.draft = draft;
    this.editedAt = editedAt;
    for (const listener of this.listeners) listener();
  }

  async open(client = this.host.connect()) {
    const connection = this.sync.connect({
      client,
      onSuperseded: (restore) => this.offers.push(restore),
    });
    this.disconnect = connection.disconnect;
    await connection.ready;
  }

  close() {
    this.disconnect?.();
  }

  type(text: string, attachments: Record<string, unknown>[] = this.draft?.attachments ?? []) {
    this.set(text || attachments.length > 0 ? { text, attachments } : null, this.now());
  }

  send() {
    this.set(null, this.now());
  }
}

const settle = () => vi.advanceTimersByTimeAsync(1_000);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([
  { name: "a current host", legacy: false },
  { name: "a host that compares clocks", legacy: true },
])("a draft on two devices with $name", ({ legacy }) => {
  it("follows the user both ways with its attachments", async () => {
    const host = new FakeHost(legacy);
    const computer = new Device(host);
    const phone = new Device(host);
    await computer.open();
    await phone.open();
    computer.type("from the computer", [QUOTE]);
    await settle();
    expect(phone.draft).toEqual({ text: "from the computer", attachments: [QUOTE] });

    phone.type("from the computer, then the phone");
    await settle();
    expect(computer.draft).toEqual(phone.draft);
    expect(computer.draft?.text).toBe("from the computer, then the phone");
  });

  it("does not write anything when a device only opens it", async () => {
    const host = new FakeHost(legacy);
    const computer = new Device(host);
    await computer.open();
    computer.type("long prompt");
    await settle();
    const saves = host.saves.length;

    const phone = new Device(host);
    await phone.open();
    await settle();
    expect(phone.draft?.text).toBe("long prompt");
    expect(host.saves).toHaveLength(saves);
  });

  it("clears the other device when one sends", async () => {
    const host = new FakeHost(legacy);
    const computer = new Device(host);
    const phone = new Device(host);
    await computer.open();
    await phone.open();
    computer.type("send me");
    await settle();
    phone.send();
    await settle();
    expect(computer.draft).toBeNull();
  });

  it("clears a device that was away when the other one sent", async () => {
    const host = new FakeHost(legacy);
    const computer = new Device(host);
    const phone = new Device(host);
    await computer.open();
    await phone.open();
    computer.type("send me");
    await settle();
    phone.close();
    computer.send();
    await settle();
    await phone.open();
    await settle();
    expect(phone.draft).toBeNull();
    expect(computer.draft).toBeNull();
  });

  it("lets an edit win on a device whose clock is behind", async () => {
    const host = new FakeHost(legacy);
    const fast = new Device(host, 10 * MINUTE);
    const slow = new Device(host, -10 * MINUTE);
    await fast.open();
    await slow.open();
    fast.type("first");
    await settle();
    slow.type("second");
    await settle();
    expect(fast.draft?.text).toBe("second");
    expect(slow.draft?.text).toBe("second");
  });
});

describe("a draft with a current host", () => {
  it("keeps newer text over older text from a phone whose clock is ahead", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    await computer.open();
    computer.type("typed just now");
    await settle();

    const phone = new Device(host, 60 * MINUTE, {
      draft: { text: "typed half an hour ago", attachments: [] },
      editedAgoMs: 30 * MINUTE,
    });
    await phone.open();
    await settle();
    expect(phone.draft?.text).toBe("typed just now");
    expect(computer.draft?.text).toBe("typed just now");
  });

  it("does not let an older clear empty newer text", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    const phone = new Device(host);
    await computer.open();
    await phone.open();
    computer.type("shared");
    await settle();
    phone.close();
    phone.send();
    await vi.advanceTimersByTimeAsync(MINUTE);
    computer.type("shared, and a lot more");
    await settle();
    await phone.open();
    await settle();
    expect(computer.draft?.text).toBe("shared, and a lot more");
    expect(phone.draft?.text).toBe("shared, and a lot more");
  });

  it("does not bring back a sent draft from a device that edited it offline before", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    const phone = new Device(host);
    await computer.open();
    await phone.open();
    computer.type("question");
    await settle();
    phone.close();
    phone.type("question from the train");
    await vi.advanceTimersByTimeAsync(MINUTE);
    computer.send();
    await settle();
    await phone.open();
    await settle();
    expect(computer.draft).toBeNull();
    expect(phone.draft).toBeNull();

    // The phone's own words are offered back rather than dropped.
    expect(phone.offers).toHaveLength(1);
    phone.offers[0]!();
    await settle();
    expect(computer.draft?.text).toBe("question from the train");
  });

  it("saves an edit made offline once the device is back, if it is the newest", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    const phone = new Device(host);
    await computer.open();
    await phone.open();
    computer.type("question");
    await settle();
    phone.close();
    await vi.advanceTimersByTimeAsync(MINUTE);
    phone.type("question, revised");
    await vi.advanceTimersByTimeAsync(MINUTE);
    await phone.open();
    await settle();
    expect(computer.draft?.text).toBe("question, revised");
  });

  it("keeps text typed while the host answers and offers what the host had", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    await computer.open();
    computer.type("a long prompt from the computer");
    await settle();

    const phone = new Device(host);
    const opened = phone.open();
    phone.type("hi");
    await opened;
    await settle();
    expect(phone.draft?.text).toBe("hi");
    expect(phone.offers).toHaveLength(1);
    phone.offers[0]!();
    await settle();
    expect(computer.draft?.text).toBe("a long prompt from the computer");
  });

  it("recognises its own save after the answer to it was lost", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    await computer.open(host.connect({ losesAnswers: true }));
    computer.type("one");
    await settle();
    computer.type("one two");
    computer.close();
    await computer.open();
    await settle();
    expect(computer.draft?.text).toBe("one two");
    expect(host.held?.record?.text).toBe("one two");
    expect(computer.offers).toHaveLength(0);
  });

  it("saves an edit whose pause the composer did not wait out", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    await computer.open();
    computer.type("switching chats right away");
    computer.close();
    await settle();
    expect(host.held?.record?.text).toBe("switching chats right away");
  });

  it("leaves attachments alone when an older app saves text without them", async () => {
    const host = new FakeHost();
    const computer = new Device(host);
    await computer.open();
    computer.type("with a quote", [QUOTE]);
    await settle();

    host.saveFromOlderApp("with a quote, from an older phone");
    await settle();
    expect(computer.draft).toEqual({
      text: "with a quote, from an older phone",
      attachments: [QUOTE],
    });

    // An older app with only an attachment saves empty text.
    host.saveFromOlderApp("");
    await settle();
    expect(computer.draft?.text).toBe("with a quote, from an older phone");
    expect(host.held?.record?.text).toBe("with a quote, from an older phone");
  });

  it("does not upload a draft from an earlier session that the host does not know", async () => {
    const host = new FakeHost();
    const phone = new Device(host, 0, {
      draft: { text: "maybe sent elsewhere already", attachments: [] },
      editedAgoMs: MINUTE,
    });
    await phone.open();
    await settle();
    expect(host.saves).toEqual([]);
    expect(phone.draft?.text).toBe("maybe sent elsewhere already");
    phone.type("still working on this");
    await settle();
    expect(host.saves).toEqual(["still working on this"]);
  });
});
