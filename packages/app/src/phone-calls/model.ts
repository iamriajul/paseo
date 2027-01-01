import type {
  PhoneCallsConfigPatch,
  PhoneCallsLinkMethod,
  PhoneCallsStatus,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";

/** The part of the daemon client the Calls settings use. */
export interface PhoneCallsClient {
  getLastServerInfoMessage(): { features?: { phoneCalls?: boolean } | null } | null;
  observePhoneCallsStatus(): {
    subscribe(observer: {
      snapshot(snapshot: { status: PhoneCallsStatus }): void;
      update(message: SessionOutboundMessage): void;
      error?(error: unknown): void;
    }): () => void;
    release(): Promise<void>;
  };
  configurePhoneCalls(patch: PhoneCallsConfigPatch): Promise<PhoneCallsStatus>;
  startPhoneCallsLink(method: PhoneCallsLinkMethod): Promise<PhoneCallsStatus>;
  cancelPhoneCallsLink(): Promise<PhoneCallsStatus>;
  unlinkPhoneCalls(): Promise<PhoneCallsStatus>;
  testPhoneCall(): Promise<string>;
}

/** Where the model finds the host's client, which changes as the host reconnects. */
export interface PhoneCallsHost {
  getClient(): PhoneCallsClient | null;
  subscribe(listener: () => void): () => void;
}

export type PhoneCallsState =
  | { kind: "offline" }
  | { kind: "unsupported" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; status: PhoneCallsStatus };

/** One host's phone calls. It observes the host only while something is subscribed. */
export function createPhoneCallsModel(host: PhoneCallsHost) {
  let state: PhoneCallsState = { kind: "offline" };
  let client: PhoneCallsClient | null = null;
  let stopObserving: (() => void) | null = null;
  let stopHost: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: PhoneCallsState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const observe = (observed: PhoneCallsClient) => {
    const observation = observed.observePhoneCallsStatus();
    const publishIfCurrent = (next: PhoneCallsState) => {
      if (client === observed) publish(next);
    };
    observation.subscribe({
      snapshot: ({ status }) => publishIfCurrent({ kind: "ready", status }),
      update: (message) => {
        if (message.type !== "phone_calls.status.changed") return;
        publishIfCurrent({ kind: "ready", status: message.payload.status });
      },
      error: (error) => publishIfCurrent({ kind: "error", message: errorMessage(error) }),
    });
    return () => {
      observation
        .release()
        .catch((error: unknown) => console.error("Phone calls subscription cleanup failed", error));
    };
  };

  const sync = () => {
    const candidate = host.getClient();
    // The runtime keeps a client across reconnects but clears server info until the handshake.
    const next = candidate?.getLastServerInfoMessage() ? candidate : null;
    if (next === client) return;
    stopObserving?.();
    stopObserving = null;
    client = next;
    if (!next) return publish({ kind: "offline" });
    // COMPAT(phoneCalls): added in v0.22.910, remove gate after 2027-07-01.
    if (next.getLastServerInfoMessage()?.features?.phoneCalls !== true) {
      return publish({ kind: "unsupported" });
    }
    publish({ kind: "loading" });
    try {
      stopObserving = observe(next);
    } catch (error) {
      // The connection dropped after the handshake; the next sync starts over.
      publish({ kind: "error", message: errorMessage(error) });
    }
  };

  const stop = () => {
    stopHost?.();
    stopHost = null;
    stopObserving?.();
    stopObserving = null;
    client = null;
    state = { kind: "offline" };
  };

  const run = async (
    action: (current: PhoneCallsClient) => Promise<PhoneCallsStatus>,
  ): Promise<void> => {
    const current = requireClient();
    const status = await action(current);
    if (client === current) publish({ kind: "ready", status });
  };

  const requireClient = (): PhoneCallsClient => {
    if (!client) throw new Error("The host is not connected.");
    return client;
  };

  return {
    getSnapshot: (): PhoneCallsState => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (!stopHost) {
        stopHost = host.subscribe(sync);
        sync();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    configure: (patch: PhoneCallsConfigPatch) =>
      run((current) => current.configurePhoneCalls(patch)),
    startLink: (method: PhoneCallsLinkMethod) =>
      run((current) => current.startPhoneCallsLink(method)),
    cancelLink: () => run((current) => current.cancelPhoneCallsLink()),
    unlink: () => run((current) => current.unlinkPhoneCalls()),
    testCall: () => requireClient().testPhoneCall(),
  };
}

export type PhoneCallsModel = ReturnType<typeof createPhoneCallsModel>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
