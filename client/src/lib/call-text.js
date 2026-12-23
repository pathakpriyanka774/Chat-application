import { formatDuration } from "./format";

/**
 * How a finished call reads, from my side: { title, detail, missed }.
 * call: { kind, status, duration }; out: I made the call.
 */
export function callSummary(call, out) {
  const kind = call.kind === "video" ? "Video call" : "Voice call";
  const what = call.kind === "video" ? "video call" : "voice call";
  switch (call.status) {
    case "ended":
      return { title: kind, detail: call.duration ? formatDuration(call.duration) : "" };
    case "missed":
      return out ? { title: kind, detail: "No answer" } : { title: `Missed ${what}`, detail: "", missed: true };
    case "declined":
      return { title: kind, detail: out ? "Declined" : "You declined" };
    case "failed":
      return { title: kind, detail: "Couldn't connect" };
    default:
      return { title: kind, detail: "" };
  }
}

/** One line for previews: "Voice call (2:31)", "Missed video call". */
export function callLine(call, out) {
  const { title, detail } = callSummary(call, out);
  return detail ? `${title} (${detail})` : title;
}
