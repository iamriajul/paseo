import type { PhoneCallOutcome } from "@getpaseo/protocol/messages";
import type { StoredCall } from "./store.js";

const WHAT_HAPPENED: Record<PhoneCallOutcome, string> = {
  completed: "The user answered, and the questions were settled.",
  ended_early: "The user answered, but the call ended before everything was settled.",
  ended:
    "The user answered, and the call ended. Nobody summed it up, so read in the transcript what was settled.",
  call_later: "The user answered and asked to be called at another time.",
  nobody_spoke: "The call was picked up, but nobody spoke.",
  declined: "The user declined the call.",
  busy: "The user was on another call.",
  no_answer: "The user did not answer.",
  failed: "The call could not be made.",
  not_allowed: "The call was not made, because the user's rules did not allow it any more.",
  interrupted: "Paseo stopped before the call was over.",
};

const NEXT_STEP: Partial<Record<PhoneCallOutcome, string>> = {
  ended_early: "Ask for what is still open in your reply, not with another call right away.",
  ended: "Ask for what is still open, if anything, in your reply.",
  call_later: "Call again at the time they named, or ask in your reply.",
};
const ASK_IN_REPLY = "Ask your questions in your reply. Do not call again right away.";

/** The message the calling agent gets when its call is over. */
export function formatCallReport(call: StoredCall): string {
  const outcome = call.outcome ?? "failed";
  const parts = [
    `Phone call "${call.title}" (${call.id}): ${WHAT_HAPPENED[outcome]}${call.detail ? ` ${call.detail.replace(/\.$/, "")}.` : ""}`,
  ];
  if (call.summary) {
    parts.push(`Summary of what was decided, written by a model:\n${call.summary}`);
  }
  if (call.openQuestions.length > 0) {
    parts.push(
      `The user asked, and your brief had no answer. Answer these in your reply:\n${call.openQuestions.map((question) => `- ${question}`).join("\n")}`,
    );
  }
  if (call.transcript.length > 0) {
    parts.push(
      `Transcript. The lines marked User are the user's own words and count like a message from them. They were turned into text by a machine, so a word can be wrong. Where the summary differs, the transcript counts.\n${call.transcript.map(({ role, text }) => `${role === "user" ? "User" : "Voice"}: ${text}`).join("\n")}`,
    );
  }
  if (outcome !== "completed") parts.push(NEXT_STEP[outcome] ?? ASK_IN_REPLY);
  return parts.join("\n\n");
}
