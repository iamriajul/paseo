import { expect, it } from "vitest";
import type { PhoneCallsStatus, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { createPhoneCallsModel, type PhoneCallsClient } from "./model";

const STATUS: PhoneCallsStatus = {
  supported: true,
  voiceReady: true,
  enabled: false,
  link: { state: "unlinked" },
  ownerNumber: null,
  allowedAgentIds: [],
  quietHours: { enabled: true, start: "22:00", end: "08:00" },
  timeZone: "UTC",
  dailyLimit: 5,
  callsToday: 0,
  ringSeconds: 45,
  recent: [],
};

function createHost({ supported = true } = {}) {
  let push: (message: SessionOutboundMessage) => void = () => {};
  let released = 0;
  const client: PhoneCallsClient = {
    getLastServerInfoMessage: () => ({ features: { phoneCalls: supported } }),
    observePhoneCallsStatus: () => ({
      subscribe(observer) {
        observer.snapshot({ status: STATUS });
        push = observer.update;
        return () => {};
      },
      release: async () => {
        released += 1;
      },
    }),
    configurePhoneCalls: async (patch) => ({ ...STATUS, enabled: patch.enabled ?? false }),
    startPhoneCallsLink: async () => STATUS,
    cancelPhoneCallsLink: async () => STATUS,
    unlinkPhoneCalls: async () => STATUS,
    testPhoneCall: async () => "call",
  };
  let current: PhoneCallsClient | null = client;
  let notify = () => {};
  return {
    model: createPhoneCallsModel({
      getClient: () => current,
      subscribe: (listener) => {
        notify = listener;
        return () => {};
      },
    }),
    push: (status: PhoneCallsStatus) =>
      push({ type: "phone_calls.status.changed", payload: { subscriptionId: "one", status } }),
    disconnect() {
      current = null;
      notify();
    },
    countReleased: () => released,
  };
}

it("follows the host's status, and lets go of it when nobody looks", async () => {
  const host = createHost();
  const stop = host.model.subscribe(() => {});
  expect(host.model.getSnapshot()).toEqual({ kind: "ready", status: STATUS });
  host.push({ ...STATUS, callsToday: 2 });
  expect(host.model.getSnapshot()).toMatchObject({ status: { callsToday: 2 } });
  await host.model.configure({ enabled: true });
  expect(host.model.getSnapshot()).toMatchObject({ status: { enabled: true } });
  stop();
  expect(host.countReleased()).toBe(1);
});

it("says when the host is too old or away", () => {
  const old = createHost({ supported: false });
  old.model.subscribe(() => {});
  expect(old.model.getSnapshot()).toEqual({ kind: "unsupported" });

  const host = createHost();
  host.model.subscribe(() => {});
  host.disconnect();
  expect(host.model.getSnapshot()).toEqual({ kind: "offline" });
  expect(() => host.model.testCall()).toThrow("not connected");
});
