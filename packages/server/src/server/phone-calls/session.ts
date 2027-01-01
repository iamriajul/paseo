import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { SessionDelivery } from "../session/owned-subscriptions/index.js";
import { PhoneCallRefusedError, type PhoneCalls } from "./index.js";

/** Adapts phone calls to a Paseo client session. */
export class PhoneCallsSession {
  constructor(
    private readonly phoneCalls: PhoneCalls,
    private readonly delivery: SessionDelivery,
    private readonly emit: (message: SessionOutboundMessage) => void,
  ) {}

  dispatch(message: SessionInboundMessage): Promise<void> | undefined {
    if (!message.type.startsWith("phone_calls.")) return;
    return this.handle(message);
  }

  private async handle(message: SessionInboundMessage): Promise<void> {
    try {
      await this.execute(message);
    } catch (error) {
      if (!("requestId" in message) || !message.requestId) return;
      this.emit({
        type: "rpc_error",
        payload: {
          requestId: message.requestId,
          requestType: message.type,
          code: error instanceof PhoneCallRefusedError ? "phone_call_refused" : "phone_calls_error",
          error: getErrorMessage(error),
        },
      });
    }
  }

  private async execute(message: SessionInboundMessage): Promise<void> {
    const { phoneCalls } = this;
    switch (message.type) {
      case "phone_calls.get_status.request":
        return this.getStatus(message);
      case "phone_calls.configure.request": {
        const { type: _type, requestId, ...patch } = message;
        await phoneCalls.configure(patch);
        this.emit({
          type: "phone_calls.configure.response",
          payload: { requestId, status: phoneCalls.getStatus() },
        });
        return;
      }
      case "phone_calls.link.start.request": {
        if (message.method === "code" && !message.phone) {
          throw new PhoneCallRefusedError("Enter the number you want to link.");
        }
        phoneCalls.startLink(
          message.method === "code" && message.phone
            ? { method: "code", phone: message.phone }
            : { method: "qr" },
        );
        this.emit({
          type: "phone_calls.link.start.response",
          payload: { requestId: message.requestId, status: phoneCalls.getStatus() },
        });
        return;
      }
      case "phone_calls.link.cancel.request":
        phoneCalls.cancelLink();
        this.emit({
          type: "phone_calls.link.cancel.response",
          payload: { requestId: message.requestId, status: phoneCalls.getStatus() },
        });
        return;
      case "phone_calls.unlink.request":
        await phoneCalls.unlink();
        this.emit({
          type: "phone_calls.unlink.response",
          payload: { requestId: message.requestId, status: phoneCalls.getStatus() },
        });
        return;
      case "phone_calls.test.request": {
        const callId = await phoneCalls.testCall();
        this.emit({
          type: "phone_calls.test.response",
          payload: { requestId: message.requestId, callId },
        });
        return;
      }
    }
  }

  private getStatus(
    message: Extract<SessionInboundMessage, { type: "phone_calls.get_status.request" }>,
  ): void {
    const status = this.phoneCalls.getStatus();
    if (!message.observe) {
      this.emit({
        type: "phone_calls.get_status.response",
        payload: { requestId: message.requestId, status },
      });
      return;
    }
    let stop = () => {};
    const owner = this.delivery.begin("phone_calls.status", undefined, () => stop());
    stop = this.phoneCalls.subscribe((changed) => {
      owner.emit({
        type: "phone_calls.status.changed",
        payload: { subscriptionId: owner.id, status: changed },
      });
    });
    this.emit({
      type: "phone_calls.get_status.response",
      payload: { requestId: message.requestId, subscriptionId: owner.id, status },
    });
  }
}
