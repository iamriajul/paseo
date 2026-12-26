import { isCacheWarmPrompt } from "@getpaseo/protocol/agent-cache-warm";
import type { AgentTimelineSearchFilters } from "@getpaseo/protocol/messages";
import MarkdownIt from "markdown-it";
import { setImmediate } from "node:timers/promises";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";
import { projectTimelineRows } from "../timeline-projection.js";

const markdown = new MarkdownIt({ html: false });
const PAGE_SIZE = 200;
interface SearchLocation {
  seq: number;
  role: "user" | "assistant";
  count: number;
}
interface SearchInput {
  rows: readonly AgentTimelineRow[];
  query: string;
  cursor?: number;
  filters?: AgentTimelineSearchFilters;
}

// Discovery is deliberately approximate. Only the client can verify displayed text, so
// `count` estimates rendered occurrences and the client replaces it with the rendered
// count once the message is on screen. Blocks are counted separately, and the Markdown
// source is never searched whole, because a match the client cannot highlight — across
// a block boundary, or on syntax the reader never sees — still inflates the total until
// navigation reaches that message and drops it.
function searchableBlocks(text: string): string[] {
  return markdown
    .parse(text, {})
    .map((token) => {
      if (token.type === "inline") {
        return (token.children ?? [])
          .map((child) => {
            if (child.type === "text" || child.type === "code_inline") return child.content;
            if (child.type === "softbreak" || child.type === "hardbreak") return "\n";
            return "";
          })
          .join("");
      }
      if (token.type === "fence" || token.type === "code_block") return token.content;
      return "";
    })
    .filter(Boolean);
}

function searchPattern(query: string): RegExp {
  const source = query
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  return new RegExp(source, "giu");
}

function countMatches(text: string, pattern: RegExp): number {
  let count = 0;
  for (const _ of text.matchAll(pattern)) count += 1;
  return count;
}

function resolveSearchableItem(
  item: AgentTimelineRow["item"],
  filters: ResolvedSearchFilters,
): { role: SearchLocation["role"]; blocks: string[] } | null {
  if (item.type === "assistant_message") {
    if (!filters.assistantReplies) return null;
    return { role: "assistant", blocks: searchableBlocks(item.text.replace(/\r/g, "")) };
  }
  if (item.type === "tool_call" && item.agentMessage?.event === "message") {
    if (!filters.agentMessages) return null;
    return { role: "user", blocks: [item.agentMessage.text.replace(/\r/g, "")] };
  }
  if (item.type === "user_message") {
    const isAgentSent = Boolean(item.resume) || isCacheWarmPrompt(item.text);
    if (isAgentSent ? !filters.agentMessages : !filters.myMessages) return null;
    return { role: "user", blocks: [item.text.replace(/\r/g, "")] };
  }
  return null;
}

interface ResolvedSearchFilters {
  myMessages: boolean;
  agentMessages: boolean;
  assistantReplies: boolean;
}

function resolveFilters(filters?: AgentTimelineSearchFilters): ResolvedSearchFilters {
  return {
    myMessages: filters?.myMessages ?? true,
    agentMessages: filters?.agentMessages ?? true,
    assistantReplies: filters?.assistantReplies ?? true,
  };
}

export async function searchTimeline({ rows, query, cursor = 0, filters }: SearchInput) {
  const locations: SearchLocation[] = [];
  if (!query.trim()) return { locations, nextCursor: null };
  const resolvedFilters = resolveFilters(filters);
  if (
    !resolvedFilters.myMessages &&
    !resolvedFilters.agentMessages &&
    !resolvedFilters.assistantReplies
  ) {
    return { locations, nextCursor: null };
  }
  const pattern = searchPattern(query);
  let lastYield = performance.now();
  for (const entry of projectTimelineRows({ rows, mode: "projected" })) {
    if (entry.seqEnd <= cursor) continue;
    const target = resolveSearchableItem(entry.item, resolvedFilters);
    if (!target) continue;
    const count = target.blocks.reduce((sum, block) => sum + countMatches(block, pattern), 0);
    if (count) {
      if (locations.length === PAGE_SIZE) {
        return { locations, nextCursor: locations[PAGE_SIZE - 1]!.seq };
      }
      locations.push({
        seq: entry.seqEnd,
        role: target.role,
        count,
      });
    }
    if (performance.now() - lastYield >= 8) {
      await setImmediate();
      lastYield = performance.now();
    }
  }
  return { locations, nextCursor: null };
}
