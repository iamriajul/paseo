function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STRUCTURED_COUNT_PREFIX = /^(?:[A-Za-z0-9_]+_count=\d+\r?\n)+\r?\n/;

function parseJsonText(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    const stripped = value.replace(STRUCTURED_COUNT_PREFIX, "");
    if (stripped === value) return undefined;
    try {
      return JSON.parse(stripped) as unknown;
    } catch {
      return undefined;
    }
  }
}

function isOutputWrapper(record: Record<string, unknown>): boolean {
  for (const key of Object.keys(record)) {
    if (key !== "output" && key !== "files") return false;
  }
  return record.output !== undefined;
}

function unwrapMcpEnvelope(output: unknown): unknown {
  if (!isRecord(output)) return output;

  if (output.structuredContent !== undefined) {
    return output.structuredContent;
  }

  if (Array.isArray(output.content) && output.content.length === 1) {
    const item = output.content[0];
    if (isRecord(item) && item.type === "text") {
      return parseJsonText(item.text) ?? item.text;
    }
  }

  return output;
}

/**
 * The tool's own result inside an MCP or provider envelope: structured content,
 * one JSON/text content item, or a wrapper record whose own `output` holds it.
 */
export function unwrapMcpResult(output: unknown): unknown {
  const unwrapped = unwrapMcpEnvelope(output);
  const parsed =
    typeof unwrapped === "string" ? (parseJsonText(unwrapped) ?? unwrapped) : unwrapped;
  if (isRecord(parsed) && parsed.output !== undefined && isOutputWrapper(parsed)) {
    const inner =
      typeof parsed.output === "string"
        ? (parseJsonText(parsed.output) ?? parsed.output)
        : parsed.output;
    return unwrapMcpEnvelope(inner);
  }
  return parsed;
}
