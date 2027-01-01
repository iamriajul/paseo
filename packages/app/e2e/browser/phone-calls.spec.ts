import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import type { IsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import {
  createAgentOn,
  openCallsSettings,
  scanOnSparePhone,
  startPhoneCallsHost,
} from "../support/helpers/phone-calls";

// Starting a host and the page takes most of the default minute on a loaded runner.
test.describe.configure({ timeout: 120_000 });

let daemon: IsolatedHostDaemon;
test.beforeEach(async () => {
  daemon = await startPhoneCallsHost();
});
test.afterEach(async () => {
  await daemon.close();
});

test("links a spare number with a QR code, and sets who may call, when and whom", async ({
  page,
}, testInfo) => {
  const agentId = await createAgentOn(daemon, "Release helper");
  await openCallsSettings(page, daemon);
  const testCall = page.getByTestId("phone-calls-test");
  await expect(testCall).toContainText("Link the spare number first");
  await expect(page.getByTestId("phone-calls-agents")).toContainText("No agent may call you yet");
  await page.screenshot({ path: testInfo.outputPath("calls-off.png"), fullPage: true });

  await page.getByTestId("phone-calls-link-start").click();
  await page.getByTestId("phone-calls-qr-start").click();
  await expect(page.getByTestId("phone-calls-qr").locator("svg")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("calls-qr.png") });
  await scanOnSparePhone(daemon);
  await expect(page.getByTestId("phone-calls-linked")).toContainText("+15550100");
  await page.getByTestId("phone-calls-link-sheet").getByText("Close", { exact: true }).click();
  await expect(page.getByTestId("phone-calls-link")).toContainText("Linked and ready to call");

  await page.getByTestId("phone-calls-owner").getByRole("button").click();
  await page.getByTestId("phone-calls-owner-input").fill("001 (555) 0112");
  await page.getByTestId("phone-calls-owner-save").click();
  await expect(page.getByTestId("phone-calls-owner")).toContainText("+15550112");

  await page.getByTestId("phone-calls-enabled").getByRole("switch").click();
  await page.getByTestId("phone-calls-agent-add").click();
  await page.getByTestId("phone-calls-agent-search").fill("release");
  await page
    .getByTestId("phone-calls-agent-sheet")
    .getByTestId(`phone-calls-agent-${agentId}`)
    .getByRole("button")
    .click();
  await expect(page.getByTestId("phone-calls-agents")).toContainText("Release helper");

  await page.getByTestId("phone-calls-quiet-start").getByRole("button").click();
  await page.getByRole("menuitem", { name: "23:00" }).click();
  await expect(page.getByTestId("phone-calls-quiet-start")).toContainText("23:00");

  await testCall.getByRole("button").click();
  await expect(page.getByTestId("phone-calls-recent")).toContainText("Test call");
  await expect(page.getByTestId("phone-calls-recent")).toContainText("Failed");
  await page.screenshot({ path: testInfo.outputPath("calls-set-up.png"), fullPage: true });

  await page.reload();
  await expect(page.getByTestId("phone-calls-owner")).toContainText("+15550112", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("phone-calls-enabled").getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByTestId("phone-calls-agents")).toContainText("Release helper");
  await expect(page.getByTestId("phone-calls-quiet-start")).toContainText("23:00");
  expect("first CI round keeps the screenshots").toBe("removed in the next push");
});

test("on a phone, the spare number is linked with a code to type", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCallsSettings(page, daemon);
  await page.screenshot({ path: testInfo.outputPath("calls-phone.png") });
  await page.getByTestId("phone-calls-link-start").click();
  const start = page.getByTestId("phone-calls-code-start");
  await expect(start).toBeDisabled();
  await page.getByTestId("phone-calls-spare-input").fill("+1 555 0100");
  await start.click();
  await expect(page.getByTestId("phone-calls-code")).toHaveText("ABCD-EFGH");
  await page.screenshot({ path: testInfo.outputPath("calls-phone-code.png") });
  await scanOnSparePhone(daemon);
  await expect(page.getByTestId("phone-calls-linked")).toBeVisible();
  expect("first CI round keeps the screenshots").toBe("removed in the next push");
});
