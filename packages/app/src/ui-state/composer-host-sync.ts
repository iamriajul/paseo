import { getAttachmentKey } from "@/composer/attachments/workspace-cleanup";
import { hasDraftContent } from "@/composer/draft/input-draft-core";
import {
  NEW_WORKSPACE_PICKER_ATTACHMENT_OWNER,
  type UserComposerAttachment,
  type WorkspaceComposerAttachment,
} from "@/attachments/types";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { useDraftStore } from "@/stores/draft-store";
import { isUserComposerAttachment } from "@/stores/draft-store/state";
import {
  canonicalJson,
  HostDraftSync,
  type HostDraftClient,
  type LocalDraftPort,
  type SharedDraft,
  type WireAttachment,
} from "./host-draft-sync";
import { toWireComposerKey, toWireWorkspaceAttachmentsKey } from "./keys";
import { parseSharedWorkspaceAttachment } from "./workspace-attachment-schema";

/**
 * A draft is saved again after every pause in typing, so one long transcript or issue body must not
 * travel with each of them. Something larger stays on the device it was attached on.
 */
const MAX_SHARED_ATTACHMENT_CHARS = 64_000;

/** Kept for the life of the app, so a composer that remounts still knows what the host has. */
const syncs = new Map<string, HostDraftSync>();

function getSync(serverId: string, localKey: string, create: () => HostDraftSync): HostDraftSync {
  const key = `${serverId}|${localKey}`;
  let sync = syncs.get(key);
  if (!sync) {
    sync = create();
    syncs.set(key, sync);
  }
  return sync;
}

export function resetComposerHostSyncForTests(): void {
  syncs.clear();
}

/** Null for a draft that belongs to this device only. */
export function getComposerDraftSync(serverId: string, draftKey: string): HostDraftSync | null {
  const wireKey = toWireComposerKey(draftKey);
  if (!wireKey) return null;
  return getSync(
    serverId,
    draftKey,
    () => new HostDraftSync(wireKey, createComposerDraftPort(draftKey)),
  );
}

/**
 * Elements picked on a page and pull request context belong to a workspace, not to one chat, so
 * they are saved beside the drafts under a key of their own.
 */
export function getWorkspaceAttachmentsSync(
  serverId: string,
  scopeKey: string,
): HostDraftSync | null {
  const wireKey = toWireWorkspaceAttachmentsKey(scopeKey);
  if (!wireKey) return null;
  return getSync(
    serverId,
    scopeKey,
    () => new HostDraftSync(wireKey, createWorkspaceAttachmentsPort(scopeKey)),
  );
}

/** An image's bytes are on this device, and the picker's choice belongs to the screen it is on. */
function followsUser(attachment: UserComposerAttachment): boolean {
  if (attachment.kind === "image") return false;
  if (attachment.kind === "github_pr" && attachment.owner === NEW_WORKSPACE_PICKER_ATTACHMENT_OWNER)
    return false;
  return isSmallEnough(attachment);
}

function isSmallEnough(attachment: object): boolean {
  return JSON.stringify(attachment).length <= MAX_SHARED_ATTACHMENT_CHARS;
}

function toWire(attachment: object): WireAttachment {
  return { ...attachment };
}

function toSharedDraft(text: string, attachments: WireAttachment[]): SharedDraft {
  return text.length > 0 || attachments.length > 0 ? { text, attachments } : null;
}

export function createComposerDraftPort(draftKey: string): LocalDraftPort {
  const store = useDraftStore;
  return {
    read() {
      store.getState().flushDraftText(draftKey);
      const input = store.getState().getDraftInput(draftKey);
      return {
        draft: toSharedDraft(
          input?.text ?? "",
          (input?.attachments ?? []).filter(followsUser).map(toWire),
        ),
        editedAt: store.getState().drafts[draftKey]?.updatedAt ?? 0,
      };
    },
    isEmpty() {
      const record = store.getState().drafts[draftKey];
      return record?.lifecycle !== "active" || !hasDraftContent(record.input);
    },
    apply({ draft, editedAt, includesAttachments }) {
      const kept = (store.getState().getDraftInput(draftKey)?.attachments ?? []).filter(
        (attachment) => !followsUser(attachment),
      );
      const received = (draft?.attachments ?? []).flatMap((attachment: unknown) =>
        isUserComposerAttachment(attachment) ? [attachment] : [],
      );
      store.getState().applyHostDraft({
        draftKey,
        draft: {
          text: draft?.text ?? "",
          attachments: [...received, ...kept],
        },
        editedAt,
        includesAttachments,
      });
    },
    subscribe(listener) {
      return store.subscribe((state, previous) => {
        if (state.drafts[draftKey] !== previous.drafts[draftKey]) listener();
      });
    },
  };
}

/** The review attachment is left out: review comments have their own sync. */
function toSharedWorkspaceAttachment(attachment: WorkspaceComposerAttachment) {
  if (attachment.kind === "review") return null;
  if (attachment.kind !== "browser_element") {
    return isSmallEnough(attachment) ? attachment : null;
  }
  // The element's description says what was picked. Its picture is a file on this device.
  const { screenshot: _screenshot, ...element } = attachment.attachment;
  const shared = { kind: attachment.kind, attachment: element };
  return isSmallEnough(shared) ? shared : null;
}

export function createWorkspaceAttachmentsPort(scopeKey: string): LocalDraftPort {
  const store = useWorkspaceAttachmentsStore;
  const current = () => store.getState().attachmentsByScope[scopeKey] ?? [];
  const readShared = () =>
    current().flatMap((attachment) => toSharedWorkspaceAttachment(attachment) ?? []);
  // The store keeps no times. An empty list the user never touched has none either.
  let seen = canonicalJson([]);
  let editedAt = 0;

  return {
    read() {
      const attachments = readShared().map(toWire);
      const json = canonicalJson(attachments);
      if (json !== seen) {
        seen = json;
        editedAt = Date.now();
      }
      return { draft: toSharedDraft("", attachments), editedAt };
    },
    isEmpty: () => current().length === 0,
    apply(version) {
      const existing = current();
      const local = new Map(
        existing.map((attachment) => [getAttachmentKey(attachment), attachment] as const),
      );
      const received = (version.draft?.attachments ?? []).flatMap((wire) => {
        const attachment = parseSharedWorkspaceAttachment(wire);
        // This device's own copy may have the picture.
        return attachment ? [local.get(getAttachmentKey(attachment)) ?? attachment] : [];
      });
      const kept = existing.filter((attachment) => !toSharedWorkspaceAttachment(attachment));
      store.getState().setWorkspaceAttachments({ scopeKey, attachments: [...received, ...kept] });
      seen = canonicalJson(readShared().map(toWire));
      editedAt = version.editedAt;
    },
    subscribe(listener) {
      return store.subscribe((state, previous) => {
        if (state.attachmentsByScope[scopeKey] !== previous.attachmentsByScope[scopeKey]) {
          listener();
        }
      });
    },
  };
}

/** Clears a draft no composer on this device has open. */
export async function clearComposerOnHost(input: {
  client: Pick<HostDraftClient, "clearUiState">;
  clientDraftKey: string;
}): Promise<void> {
  const wireKey = toWireComposerKey(input.clientDraftKey);
  if (!wireKey) {
    return;
  }
  try {
    await input.client.clearUiState({
      namespace: "composer",
      key: wireKey,
      updatedAt: new Date().toISOString(),
      ageMs: 0,
    });
  } catch (error: unknown) {
    console.warn("[ui-state] composer clear failed", error);
  }
}
