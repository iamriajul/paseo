import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import type { PrHint } from "@/git/pr-hint";
import type { SidebarChecksDisplay } from "@/components/sidebar/display-preferences/checks-display";
import type { SidebarRowItems } from "@/components/sidebar/display-preferences/row-items";
import type { WorkspaceTodoSummary } from "@/todos/workspace-todo-store";
import { selectCheckSummary, type CheckSummary } from "./check-summary";
import type { WorkspaceServiceSummary } from "./service-summary";

/**
 * What ends up on the line under a workspace title, in the order it is read: where the
 * workspace lives, what change it belongs to, whether that change is passing, what it is
 * running, and what someone filed it under. Identity first, then the work, then the work's
 * state, then the labels a person put on it.
 *
 * Labels are one item rather than one per label: they are drawn as a run of chips that shrinks
 * as a whole when the line runs out of room.
 */
export type MetaRowItem =
  | { kind: "branch"; name: string }
  | { kind: "project"; name: string }
  | { kind: "host" }
  | { kind: "changeRequest"; hint: PrHint }
  | { kind: "checks"; summary: CheckSummary; label: boolean }
  | { kind: "diff"; additions: number; deletions: number }
  | { kind: "todos"; summary: WorkspaceTodoSummary }
  | { kind: "services"; summary: WorkspaceServiceSummary }
  | { kind: "labels"; labels: readonly WorkspaceLabelDefinition[] }
  /**
   * text: countdown to the next warm-up, or to the cache expiring once the cap is spent (capped),
   * null when neither runs; flash: drawn in the warning colour this second; misses: the red count.
   */
  | { kind: "cacheWarm"; text: string | null; capped: boolean; flash: boolean; misses: number }
  | { kind: "heartbeat"; text: string };

export function loneHeartbeatText(items: readonly MetaRowItem[]): string | null {
  return items.length === 1 && items[0]?.kind === "heartbeat" ? items[0].text : null;
}

/**
 * Which peers a row should draw, given what it knows and what the user left switched on.
 *
 * Kept out of the component because this — not the markup — is the part with rules in it: every
 * toggle answers for itself, so a row can end up showing checks with no change request beside
 * them, and CI resolves from the hint even when the hint itself is not drawn.
 *
 * The host is filtered upstream, where the badge map is built: a host that should show nothing
 * has no badge to hand down, so by the time a row sees one it is meant to be drawn.
 *
 * Status grouping can swap host identity for a plain project name via `projectSubtitle`.
 */
// oxlint-disable-next-line complexity
export function selectMetaRowItems(input: {
  currentBranch: string | null;
  projectName: string | null;
  hasHostBadge: boolean;
  projectSubtitle?: string | null;
  prHint: PrHint | null;
  serviceSummary: WorkspaceServiceSummary | null;
  todoSummary?: WorkspaceTodoSummary | null;
  labels: readonly WorkspaceLabelDefinition[];
  visible: SidebarRowItems;
  checksDisplay: SidebarChecksDisplay;
  heartbeatText?: string | null;
  cacheWarmText?: string | null;
  cacheWarmCapped?: boolean;
  cacheWarmFlash?: boolean;
  /** Avoidable prompt-cache misses of the active agent's session. */
  cacheMisses?: number;
}): MetaRowItem[] {
  const {
    currentBranch,
    projectName,
    hasHostBadge,
    projectSubtitle,
    prHint,
    serviceSummary,
    todoSummary,
    labels,
    visible,
    checksDisplay,
    heartbeatText,
    cacheWarmText,
    cacheWarmCapped = false,
    cacheWarmFlash = false,
    cacheMisses = 0,
  } = input;
  const items: MetaRowItem[] = [];

  const trimmedProjectSubtitle = projectSubtitle?.trim() ?? "";
  if (currentBranch && visible.branch) {
    items.push({ kind: "branch", name: currentBranch });
  }
  if (trimmedProjectSubtitle) {
    items.push({ kind: "project", name: trimmedProjectSubtitle });
  } else if (projectName && visible.project) {
    items.push({ kind: "project", name: projectName });
  }
  if (hasHostBadge) {
    items.push({ kind: "host" });
  }
  if (prHint && visible.changeRequest) {
    items.push({ kind: "changeRequest", hint: prHint });
  }

  // Independent of the change request, even though checks are read off one. Tying them together
  // meant the checks setting could sit on a value while nothing was drawn, which is a control that
  // lies about its own state. Showing checks without the change request beside them is the
  // stranger combination, but it is the one you asked for and it is what you get.
  if (checksDisplay !== "none") {
    const summary = selectCheckSummary(prHint);
    if (summary) {
      items.push({ kind: "checks", summary, label: checksDisplay === "iconAndText" });
    }
  }

  if (todoSummary && todoSummary.total > 0 && visible.todos) {
    items.push({ kind: "todos", summary: todoSummary });
  }

  if (serviceSummary && visible.services) {
    items.push({ kind: "services", summary: serviceSummary });
  }

  if (labels.length > 0 && visible.labels) {
    items.push({ kind: "labels", labels });
  }

  // Cache warm-up sits beside the heartbeat for the same reason: it is a timer you armed, so it
  // is ambient state rather than chrome, and rowItems does not hide it. Misses ride with it, and
  // show on their own when no warm-up is armed: a cache that missed is worth seeing either way.
  const trimmedCacheWarm = cacheWarmText?.trim() ?? "";
  if (trimmedCacheWarm.length > 0 || cacheMisses > 0) {
    const counting = trimmedCacheWarm.length > 0;
    items.push({
      kind: "cacheWarm",
      text: counting ? trimmedCacheWarm : null,
      capped: counting && cacheWarmCapped,
      flash: counting && cacheWarmFlash,
      misses: cacheMisses,
    });
  }

  // Heartbeat sits last, after every other peer — including labels — so the
  // cadence reads as an ambient signal rather than competing for rank with
  // operational metadata. It is not gated by rowItems; a scheduled run is
  // state you asked for, not chrome you can hide without losing the schedule.
  const trimmedHeartbeat = heartbeatText?.trim() ?? "";
  if (trimmedHeartbeat.length > 0) {
    items.push({ kind: "heartbeat", text: trimmedHeartbeat });
  }

  return items;
}
