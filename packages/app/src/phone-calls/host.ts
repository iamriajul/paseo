import { useSyncExternalStore } from "react";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  createPhoneCallsModel,
  type PhoneCallsClient,
  type PhoneCallsModel,
  type PhoneCallsState,
} from "./model";

const models = new Map<string, PhoneCallsModel>();

/** The one phone calls model for a host. */
export function phoneCallsModelFor(serverId: string): PhoneCallsModel {
  let model = models.get(serverId);
  if (!model) {
    const runtime = getHostRuntimeStore();
    model = createPhoneCallsModel({
      getClient: (): PhoneCallsClient | null => runtime.getSnapshot(serverId)?.client ?? null,
      subscribe: (listener) => runtime.subscribe(serverId, listener),
    });
    models.set(serverId, model);
  }
  return model;
}

export function usePhoneCalls(model: PhoneCallsModel): PhoneCallsState {
  return useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
}
