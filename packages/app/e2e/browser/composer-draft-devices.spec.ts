import type { Browser, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  attachComposerTestImage,
  composerLocator,
  expectAttachmentPill,
  expectComposerDraft,
  expectComposerVisible,
  fillComposerDraft,
  submitMessage,
} from "../support/helpers/composer";
import { hideDeveloperToasts } from "../support/developer-ui.mjs";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

const AN_HOUR = 3_600_000;

/** A phone with its own app data on the same host, and a clock that runs an hour ahead. */
async function openPhone(browser: Browser, computer: Page, agent: MockAgentWorkspace) {
  const context = await browser.newContext({
    storageState: await computer.context().storageState(),
    viewport: { width: 390, height: 844 },
  });
  const phone = await context.newPage();
  await phone.clock.install({ time: Date.now() + AN_HOUR });
  await phone.addInitScript(() => {
    localStorage.removeItem("@paseo:client-id-v1");
    localStorage.removeItem("paseo-drafts");
  });
  await hideDeveloperToasts(phone);
  await openAgentRoute(phone, agent);
  await expectComposerVisible(phone);
  return { phone, close: () => context.close() };
}

const elementPill = (page: Page) => page.getByTestId("composer-review-attachment-pill");

function pickedElement(selector: string) {
  return {
    kind: "browser_element",
    attachment: {
      url: "http://localhost:3000/settings",
      selector,
      tag: "button",
      text: "Save",
      outerHTML: "<button>Save</button>",
      computedStyles: {},
      boundingRect: { x: 0, y: 0, width: 80, height: 32 },
      reactSource: null,
      parentChain: [],
      children: [],
      formatted: `<browser-element>${selector}</browser-element>`,
    },
  };
}

test("a draft and its picked elements follow the user between computer and phone", async ({
  browser,
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(180_000);
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "draft-devices-",
    title: "Draft on two devices",
  });
  let closePhone = async () => undefined as void;
  try {
    await openAgentRoute(page, agent);
    await expectComposerVisible(page);
    await e2eWorkerClient.upsertUiState({
      namespace: "composer",
      key: `workspace-attachments:workspace=${encodeURIComponent(agent.workspaceId)}`,
      record: {
        text: "",
        attachments: [pickedElement("#save"), pickedElement("#cancel")],
        lifecycle: "active",
        updatedAt: new Date().toISOString(),
      },
    });
    await expect(elementPill(page)).toHaveCount(2);
    await attachComposerTestImage(page);
    await fillComposerDraft(page, "Move these two buttons");

    const { phone, close } = await openPhone(browser, page, agent);
    closePhone = close;
    await test.step("opening the phone shows the draft and changes nothing", async () => {
      await expectComposerDraft(phone, "Move these two buttons");
      await expect(elementPill(phone)).toHaveCount(2);
      await phone.waitForTimeout(1_000);
      await expectComposerDraft(page, "Move these two buttons");
      await expect(elementPill(page)).toHaveCount(2);
      await expectAttachmentPill(page, "composer-image-attachment-pill");
    });

    await test.step("an edit on either device shows on the other", async () => {
      await fillComposerDraft(phone, "Move these two buttons to the left");
      await expectComposerDraft(page, "Move these two buttons to the left");
      await fillComposerDraft(page, "Move these two buttons to the right");
      await expectComposerDraft(phone, "Move these two buttons to the right");
    });

    await test.step("sending on the phone clears the computer, except its own image", async () => {
      await submitMessage(phone, "Move these two buttons to the right");
      await expect(composerLocator(page)).toHaveValue("");
      await expect(elementPill(page)).toHaveCount(0);
      await expectAttachmentPill(page, "composer-image-attachment-pill");
    });
  } finally {
    await closePhone();
    await agent.cleanup();
  }
});
