import { open } from "node:fs/promises";

const CHUNK_BYTES = 1024 * 1024;
/** Transcripts reach gigabytes. A session without a compaction this near its end is left as it is. */
const MAX_SCAN_BYTES = 256 * CHUNK_BYTES;
const NEWLINE = 0x0a;

const COMPACTION = Buffer.from('"subtype":"compact_boundary"');
const RECORD = Buffer.from('"type":"prompt_snapshot"');

type Mark = "compaction" | "record";

/** Quoted text can hold the same characters, so the parsed entry decides. */
function readMark(line: Buffer): Mark | null {
  if (!line.includes(COMPACTION) && !line.includes(RECORD)) return null;
  try {
    const entry = JSON.parse(line.toString("utf8")) as {
      type?: unknown;
      subtype?: unknown;
      isSidechain?: unknown;
      attachment?: { type?: unknown };
    };
    if (entry.isSidechain === true) return null;
    if (entry.type === "system" && entry.subtype === "compact_boundary") return "compaction";
    return entry.attachment?.type === "prompt_snapshot" ? "record" : null;
  } catch {
    return null;
  }
}

function findLastMark(lines: Buffer): Mark | null {
  let end = lines.length;
  while (end > 0) {
    const start = lines.lastIndexOf(NEWLINE, end - 1) + 1;
    const mark = readMark(lines.subarray(start, end));
    if (mark) return mark;
    end = start - 1;
  }
  return null;
}

/**
 * Whether the latest compaction dropped the prompt Claude Code recorded on this conversation. It
 * did when no record follows it: Claude Code then renders the prompt on the next launch that may
 * record one, whatever an older record held. Reads backwards from the end.
 */
export async function hasDroppedRecordedPrompt(transcriptPath: string): Promise<boolean> {
  const file = await open(transcriptPath, "r");
  try {
    let position = (await file.stat()).size;
    const stopAt = Math.max(0, position - MAX_SCAN_BYTES);
    // The start of a line whose beginning is in an earlier chunk.
    let tail: Buffer[] = [];
    while (position > stopAt) {
      const length = Math.min(CHUNK_BYTES, position);
      position -= length;
      const chunk = Buffer.alloc(length);
      await file.read(chunk, 0, length, position);
      const firstNewline = position === 0 ? -1 : chunk.indexOf(NEWLINE);
      if (position > 0 && firstNewline === -1) {
        tail.unshift(chunk);
        continue;
      }
      const mark = findLastMark(Buffer.concat([chunk.subarray(firstNewline + 1), ...tail]));
      if (mark) return mark === "compaction";
      tail = [chunk.subarray(0, Math.max(0, firstNewline))];
    }
    return false;
  } finally {
    await file.close();
  }
}
