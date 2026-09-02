import { getDesktopHost, isElectronRuntime } from "@/desktop/host";
import { shouldRouteWorkspaceUrlToProxiedBrowser } from "@/desktop/browser/proxy";
import {
  loadAppSettingsFromStorage,
  persistAppSettings,
  type ServiceUrlBehavior,
} from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";
import { openExternalUrl } from "@/utils/open-external-url";

export interface OpenServiceUrlOptions {
  /** Returns false to decline the URL; anything else counts as opened in-app. */
  openInApp?: (url: string) => boolean | void;
  serverId?: string;
}

export async function openServiceUrl(url: string, options?: OpenServiceUrlOptions): Promise<void> {
  const openInApp = options?.openInApp;
  if (!openInApp) {
    await openExternalUrl(url);
    return;
  }

  if (!isElectronRuntime()) {
    if (openInApp(url) !== false) {
      return;
    }
    await openExternalUrl(url);
    return;
  }

  if (
    options?.serverId &&
    shouldRouteWorkspaceUrlToProxiedBrowser({ serverId: options.serverId, url })
  ) {
    openInApp(url);
    return;
  }

  const behavior = await resolveBehavior(url);
  // Same refusal check as the non-Electron branch above: the in-app opener can
  // decline, and dropping the link on the floor is not the fallback.
  if (behavior === "in-app" && openInApp(url) !== false) {
    return;
  }
  await openExternalUrl(url);
}

async function resolveBehavior(url: string): Promise<Exclude<ServiceUrlBehavior, "ask">> {
  const settings = await loadAppSettingsFromStorage();
  if (settings.serviceUrlBehavior === "in-app" || settings.serviceUrlBehavior === "external") {
    return settings.serviceUrlBehavior;
  }

  const askWithCheckbox = getDesktopHost()?.dialog?.askWithCheckbox;
  if (typeof askWithCheckbox !== "function") {
    return "external";
  }

  const result = await askWithCheckbox(i18n.t("serviceUrl.message", { url }), {
    title: i18n.t("serviceUrl.title"),
    okLabel: i18n.t("serviceUrl.inPaseo"),
    cancelLabel: i18n.t("serviceUrl.externalBrowser"),
    checkboxLabel: i18n.t("serviceUrl.dontAskAgain"),
  });

  const choice: Exclude<ServiceUrlBehavior, "ask"> = result.confirmed ? "in-app" : "external";
  if (result.dontAskAgain) {
    await persistAppSettings({ serviceUrlBehavior: choice });
  }
  return choice;
}
