// First-seconds check of a generated app and the one automatic repair it may
// trigger. Messages from the frame are untrusted data: they are clipped,
// validated and never shown as markup.
import { clipUnits } from "./text";

export type CheckProblem = "error" | "rejection" | "empty" | "overflow";

export type CheckFailure = {
  problem: CheckProblem;
  message: string;
  info: string;
};

export type CheckResult = { ok: true } | { ok: false; failure: CheckFailure };

export const MAX_CHECK_MESSAGE = 180;
export const CHECK_SETTLE_MS = 350;
export const CHECK_EMPTY_WAIT_MS = 1200;
export const CHECK_MAX_MS = 5000;
export const CHECK_PARENT_TIMEOUT_MS =
  CHECK_MAX_MS + CHECK_EMPTY_WAIT_MS + 1500;
const MAX_MEASURE = 100000;
const PROBLEMS: CheckProblem[] = ["error", "rejection", "empty", "overflow"];
const ERROR_KINDS = [
  "TypeError",
  "ReferenceError",
  "SyntaxError",
  "RangeError",
];

function plain(value: unknown, limit = MAX_CHECK_MESSAGE) {
  if (typeof value !== "string") return "";
  // Limit before any regex runs so a huge message cannot stall the parent.
  const head = clipUnits(value, limit * 2);
  const flat = head
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clipUnits(flat, limit);
}

export function checkTimeoutFailure() {
  return failureFor({
    problem: "error",
    message: "The page did not finish loading within 5 seconds.",
  });
}

function measure(value: unknown) {
  return Number.isInteger(value)
    ? Math.min(MAX_MEASURE, Math.max(0, value as number))
    : 0;
}

export function failureFor(input: {
  problem: CheckProblem;
  message?: unknown;
  kind?: unknown;
  line?: number;
  width?: number;
  viewport?: number;
}): CheckFailure {
  const message = plain(input.message);
  if (input.problem === "error") {
    const kind = ERROR_KINDS.includes(input.kind as string)
      ? (input.kind as string)
      : "Runtime error";
    const line = Number.isInteger(input.line) ? Math.max(1, input.line!) : 0;
    const at = line ? " near line " + line + " of the document" : "";
    const text = message || "The script stopped with an error.";
    return {
      problem: "error",
      message: text,
      info:
        kind +
        at +
        ": " +
        text +
        ". Inspect and fix the failing script.",
    };
  }
  if (input.problem === "rejection") {
    const text = message || "A promise failed with no handler.";
    return {
      problem: "rejection",
      message: text,
      info:
        "Unhandled promise rejection: " +
        text +
        ". Inspect and fix the failing script.",
    };
  }
  if (input.problem === "empty") {
    return {
      problem: "empty",
      message: "The page shows nothing after loading.",
      info: "The page renders no visible content after loading. Check that the first render runs and shows the main content.",
    };
  }
  const width = measure(input.width);
  const viewport = measure(input.viewport) || 390;
  const shown = width
    ? "The page is " +
      width +
      " px wide at a " +
      viewport +
      " px phone width, so it scrolls sideways."
    : "The page scrolls sideways at a " + viewport + " px phone width.";
  return {
    problem: "overflow",
    message: shown,
    info: shown + " Make the layout fit " + viewport + " px without horizontal scrolling.",
  };
}

// Read a check message sent over the frame's private port. Unknown shapes
// are ignored. Line numbers are shifted to the app's own document.
export function readCheckResult(
  value: unknown,
  lineOffset = 0,
): CheckResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.ok === true) return { ok: true };
  if (raw.ok !== false) return null;
  if (!PROBLEMS.includes(raw.problem as CheckProblem)) return null;
  const rawLine = Number.isInteger(raw.line) ? (raw.line as number) : 0;
  const line =
    rawLine > 0 ? Math.max(1, rawLine - Math.max(0, lineOffset)) : 0;
  return {
    ok: false,
    failure: failureFor({
      problem: raw.problem as CheckProblem,
      message: raw.message,
      kind: raw.kind,
      line,
      width: measure(raw.width),
      viewport: measure(raw.viewport),
    }),
  };
}

// Only the ready message from this exact frame is accepted.
export function isFrameReady(
  event: { source: unknown; origin: string; data: unknown },
  frame: unknown,
) {
  return (
    !!frame &&
    event.source === frame &&
    event.origin === "null" &&
    event.data === "untl:ready"
  );
}

export type AutoPhase =
  | { phase: "idle" }
  | {
      phase: "checking";
      token: string;
      versionId: string;
      viaNexus: boolean;
    }
  | { phase: "fixing"; versionId: string };

// Errors made by Untl's own bridge in the frame (preview refusal, timeouts,
// busy or size refusals) are not faults of the app.
export const UNTL_ERROR_FLAG = "untlBridge";
export function isUntlError(reason: unknown) {
  return (
    !!reason &&
    typeof reason === "object" &&
    (reason as Record<string, unknown>)[UNTL_ERROR_FLAG] === true
  );
}
export function shouldReportRejection(check: boolean, reason: unknown) {
  return check && !isUntlError(reason);
}

// A build used Nexus Auto only when its receipt says so, or when Nexus was the
// provider the request actually sent to.
export function buildUsedNexus(input: {
  receiptSource?: string;
  enabled: boolean;
  provider: string;
  nexusRequest?: boolean;
}) {
  if (input.receiptSource) return input.receiptSource === "nexus";
  return (
    input.enabled &&
    (input.nexusRequest === true || input.provider === "nexus")
  );
}

// One failure starts the repair only while the first check is open, the
// server gave a token, and the build itself used Nexus Auto. After that, a
// failure is final: never loop, and never send a keyed build to Nexus.
export function decideCheck(
  state: AutoPhase,
  versionId: string,
  result: CheckResult,
): "ignore" | "pass" | "repair" | "still-fails" {
  if (state.phase === "idle" || state.versionId !== versionId)
    return "ignore";
  if (result.ok) return "pass";
  if (state.phase === "checking" && state.token && state.viaNexus)
    return "repair";
  return "still-fails";
}

const SEVERITY: Record<CheckProblem, number> = {
  overflow: 1,
  empty: 2,
  error: 3,
  rejection: 3,
};

// Keep the version whose failure is less serious. A tie keeps the first.
export function pickBetter(first: CheckFailure, second: CheckFailure) {
  return SEVERITY[second.problem] < SEVERITY[first.problem]
    ? ("second" as const)
    : ("first" as const);
}

export function describeFailure(failure: CheckFailure) {
  if (failure.problem === "error")
    return failure.message
      ? "a script error: " + failure.message
      : "a script error";
  if (failure.problem === "rejection")
    return failure.message
      ? "an unhandled error: " + failure.message
      : "an unhandled error";
  if (failure.problem === "empty") return "a blank page";
  return "sideways scrolling on a phone";
}

export function fixedLine(failure: CheckFailure, fixer: string) {
  return fixer + " fixed " + describeFailure(failure) + ".";
}
