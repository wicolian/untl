// What the Mobbin card shows when its status check fails. A preview
// workspace (the anonymous try-before-signup sandbox) is refused every
// connection route with ACCOUNT_REQUIRED: that is not an error, it is the
// sign-up step, so the card says so instead of "Could not check Mobbin".
export type StatusFailure = { locked: true } | { locked: false; message: string };

export function statusFailure(error: unknown): StatusFailure {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ACCOUNT_REQUIRED") return { locked: true };
  return { locked: false, message: "Could not check Mobbin. Reload Connections to try again." };
}
