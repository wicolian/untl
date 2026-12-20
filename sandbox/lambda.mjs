// Lambda entry point of untl-sandbox-v1. Every invocation runs in a Firecracker microVM; the
// template and its node_modules are baked into the image and only /tmp is writable.
import { runSandbox } from "./run.mjs";

export const handler = async (event, context) => {
  const left = typeof context?.getRemainingTimeInMillis === "function" ? context.getRemainingTimeInMillis() : 60_000;
  // Hosted apps are served by the guest runtime: packages stay inline in the page,
  // while three.js loads from the runtime's pinned /vendor/ build when the server
  // allows it (request.pinnedVendor or UNTL_SANDBOX_KIT contains three).
  const response = await runSandbox(event, { workRoot: "/tmp", timeoutMs: Math.max(1_000, left - 3_000), vendor: false });
  // Request content and paths stay out of the logs.
  console.log(JSON.stringify({ command: response.command, ok: response.ok, exitCode: response.exitCode, durationMs: response.durationMs, bytes: response.bytes ?? 0, diagnostics: response.diagnostics.length }));
  return response;
};
