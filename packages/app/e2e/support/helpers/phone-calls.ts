import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import { connectDaemonClient } from "./daemon-client-loader";
import { startIsolatedHostDaemon, type IsolatedHostDaemon } from "./isolated-host-daemon";
import { seedSavedSettingsHosts } from "./settings";

const FAKE_HELPER = path.resolve(
  __dirname,
  "../../../../server/src/server/phone-calls/test-utils/fake-whatsapp-helper.mjs",
);

interface SeedClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  createAgent(input: {
    provider: string;
    model: string;
    modeId: string;
    cwd: string;
    title: string;
  }): Promise<{ id: string }>;
}

/** A host whose call program is the fake one, and whose voice cannot be reached. */
export function startPhoneCallsHost(): Promise<IsolatedHostDaemon> {
  return startIsolatedHostDaemon(`calls-${randomUUID()}`, {
    environment: {
      ...process.env,
      PASEO_WHATSAPP_CALL_HELPER: FAKE_HELPER,
      PASEO_CLIPROXYAPI_BASE_URL: "http://127.0.0.1:9",
      PASEO_CLIPROXYAPI_API_KEY: "test-key",
    },
  });
}

export async function createAgentOn(daemon: IsolatedHostDaemon, title: string): Promise<string> {
  const client = await connectDaemonClient<SeedClient>({
    clientIdPrefix: "phone-calls",
    port: daemon.port,
  });
  try {
    const agent = await client.createAgent({
      provider: "mock",
      model: "e2e-fast-stream",
      modeId: "load-test",
      cwd: daemon.paseoHome,
      title,
    });
    return agent.id;
  } finally {
    await client.close();
  }
}

/** Has the phone with the spare number scan the QR code or type the code. */
export async function scanOnSparePhone(daemon: IsolatedHostDaemon): Promise<void> {
  await writeFile(path.join(daemon.paseoHome, "phone-calls", "whatsapp", "scan"), "");
}

export async function openCallsSettings(page: Page, daemon: IsolatedHostDaemon): Promise<void> {
  await seedSavedSettingsHosts(page, [
    { serverId: daemon.serverId, label: "Calls host", endpoint: `127.0.0.1:${daemon.port}` },
  ]);
  await page.goto(buildSettingsHostSectionRoute(daemon.serverId, "calls"));
  await expect(page.getByTestId("phone-calls-enabled")).toBeVisible({ timeout: 30_000 });
}
