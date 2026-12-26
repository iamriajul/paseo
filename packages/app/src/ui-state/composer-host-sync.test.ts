import { beforeEach, describe, expect, it } from "vitest";
import type { UserComposerAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import {
  buildWorkspaceAttachmentScopeKey,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { useDraftStore } from "@/stores/draft-store";
import { createComposerDraftPort, createWorkspaceAttachmentsPort } from "./composer-host-sync";

const DRAFT_KEY = "agent:srv:agt_1";
const SCOPE_KEY = buildWorkspaceAttachmentScopeKey({
  serverId: "srv",
  workspaceId: "ws-1",
  cwd: "/repo",
});

const image: UserComposerAttachment = {
  kind: "image",
  metadata: {
    id: "image-1",
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: "attachments/1",
    createdAt: 1,
  },
};
const quote: UserComposerAttachment = {
  kind: "quote",
  quote: { id: "q1", origin: "assistant", text: "quoted", partial: false },
};

type ElementAttachment = Extract<WorkspaceComposerAttachment, { kind: "browser_element" }>;

function pickedElement(selector: string): ElementAttachment {
  return {
    kind: "browser_element",
    attachment: {
      url: "http://localhost:3000/",
      selector,
      tag: "button",
      text: "Save",
      outerHTML: "<button>Save</button>",
      computedStyles: { color: "red" },
      boundingRect: { x: 1, y: 2, width: 3, height: 4 },
      reactSource: null,
      parentChain: ["body"],
      children: [],
      comment: "make it blue",
      screenshot: image.kind === "image" ? image.metadata : undefined,
      formatted: `<browser-element>${selector}</browser-element>`,
    },
  };
}

const review: WorkspaceComposerAttachment = {
  kind: "review",
  reviewDraftKey: "review:1",
  commentCount: 1,
  attachment: {
    type: "review",
    mimeType: "application/paseo-review",
    cwd: "/repo",
    mode: "uncommitted",
    baseRef: null,
    comments: [],
  },
};

const attachmentsInScope = () =>
  useWorkspaceAttachmentsStore.getState().attachmentsByScope[SCOPE_KEY] ?? [];

/** What reaches the other device: JSON, with nothing this device holds by reference. */
const overTheWire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

beforeEach(() => {
  resetWorkspaceAttachmentsStore();
  useDraftStore.setState({
    drafts: {},
    createModalDraft: null,
    attachmentFocusRequestByDraftKey: {},
    textReplacementRequestByDraftKey: {},
    receivedTextByDraftKey: {},
  });
});

describe("the composer draft that follows the user", () => {
  it("shares quotes and keeps images on this device", () => {
    const port = createComposerDraftPort(DRAFT_KEY);
    useDraftStore.getState().saveDraftInput({
      draftKey: DRAFT_KEY,
      draft: { text: "hello", attachments: [image, quote] },
    });
    expect(port.read().draft).toEqual({ text: "hello", attachments: [quote] });

    port.apply({ draft: null, editedAt: 5, includesAttachments: true });
    expect(useDraftStore.getState().getDraftInput(DRAFT_KEY)).toEqual({
      text: "",
      attachments: [image],
    });
    expect(port.read()).toEqual({ draft: null, editedAt: 5 });
  });

  it("puts a received draft in the input under the time the user edited it", () => {
    const port = createComposerDraftPort(DRAFT_KEY);
    port.apply({
      draft: overTheWire({ text: "from the laptop", attachments: [{ ...quote }] }),
      editedAt: 1234,
      includesAttachments: true,
    });
    expect(useDraftStore.getState().getDraftInput(DRAFT_KEY)).toEqual({
      text: "from the laptop",
      attachments: [quote],
    });
    expect(port.read().editedAt).toBe(1234);
    expect(useDraftStore.getState().textReplacementRequestByDraftKey[DRAFT_KEY]).toBe(1);
  });

  it("remembers received text only until that draft is sent", () => {
    const store = useDraftStore.getState();
    createComposerDraftPort(DRAFT_KEY).apply({
      draft: { text: "from the laptop", attachments: [] },
      editedAt: 1,
      includesAttachments: true,
    });
    expect(useDraftStore.getState().receivedTextByDraftKey[DRAFT_KEY]).toBe("from the laptop");
    store.clearDraftInput({ draftKey: DRAFT_KEY, lifecycle: "sent" });
    expect(useDraftStore.getState().receivedTextByDraftKey).toEqual({});
  });

  it("reads a keystroke that has not been published to the store yet", () => {
    const port = createComposerDraftPort(DRAFT_KEY);
    useDraftStore.getState().stageDraftText({ draftKey: DRAFT_KEY, text: "just typed" });
    expect(port.read().draft?.text).toBe("just typed");
  });

  it("notices a quote added from the chat", async () => {
    const port = createComposerDraftPort(DRAFT_KEY);
    let edits = 0;
    port.subscribe(() => {
      edits += 1;
    });
    if (quote.kind !== "quote") throw new Error("Expected a quote");
    await useDraftStore.getState().attachQuote({ draftKey: DRAFT_KEY, quote: quote.quote });
    expect(edits).toBe(1);
    expect(port.read().draft?.attachments).toEqual([quote]);
  });
});

describe("the page elements that follow the user", () => {
  it("shares an element without its picture and leaves the review out", () => {
    const port = createWorkspaceAttachmentsPort(SCOPE_KEY);
    expect(port.read()).toEqual({ draft: null, editedAt: 0 });
    useWorkspaceAttachmentsStore
      .getState()
      .setWorkspaceAttachments({ scopeKey: SCOPE_KEY, attachments: [pickedElement("#a"), review] });

    const { draft, editedAt } = port.read();
    expect(draft?.attachments).toHaveLength(1);
    expect(JSON.stringify(draft)).not.toContain("screenshot");
    expect(editedAt).toBeGreaterThan(0);
  });

  it("arrives whole on the other device", () => {
    const element = pickedElement("#a");
    const port = createWorkspaceAttachmentsPort(SCOPE_KEY);
    useWorkspaceAttachmentsStore
      .getState()
      .addWorkspaceAttachment({ scopeKey: SCOPE_KEY, attachment: element });
    const sent = overTheWire(port.read().draft);

    resetWorkspaceAttachmentsStore();
    port.apply({ draft: sent, editedAt: 7, includesAttachments: true });
    const { screenshot: _screenshot, ...withoutPicture } = element.attachment;
    expect(attachmentsInScope()).toEqual([{ kind: "browser_element", attachment: withoutPicture }]);
  });

  it("keeps the picture and the review when another device removes one element", () => {
    const [first, second] = [pickedElement("#a"), pickedElement("#b")];
    const port = createWorkspaceAttachmentsPort(SCOPE_KEY);
    useWorkspaceAttachmentsStore
      .getState()
      .setWorkspaceAttachments({ scopeKey: SCOPE_KEY, attachments: [first, second, review] });
    const shared = overTheWire(port.read().draft);

    port.apply({
      draft: { text: "", attachments: shared!.attachments.slice(1) },
      editedAt: 9,
      includesAttachments: true,
    });
    expect(attachmentsInScope()).toEqual([second, review]);
    expect(port.read().editedAt).toBe(9);
  });

  it("survives a change to the review comments of the same workspace", () => {
    const element = pickedElement("#a");
    const store = useWorkspaceAttachmentsStore.getState();
    store.addWorkspaceAttachment({ scopeKey: SCOPE_KEY, attachment: element });
    if (review.kind !== "review") throw new Error("Expected a review");
    store.setReviewAttachment({ scopeKey: SCOPE_KEY, attachment: review });
    expect(attachmentsInScope()).toEqual([element, review]);
    store.setReviewAttachment({ scopeKey: SCOPE_KEY, attachment: null, ifCurrent: review });
    expect(attachmentsInScope()).toEqual([element]);
  });
});
