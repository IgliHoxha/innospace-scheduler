/** Why the bot check cannot be passed here, which decides what the form advises. */
export type CheckFailure = "blocked" | "unsupported" | "slow" | "failed";

/** What a wait for a token ends in; "gone" is a form closed or pressed again mid-wait. */
export type CheckResult =
  { ok: true; token: string } | { ok: false; reason: CheckFailure | "gone" };

/** Said over the widget, the one time there is something of Cloudflare's to act on. */
export const CHECK_PROMPT =
  "Please complete the human check below to finish your reservation.";

// Cloudflare's code for its frame failing to load, which a blocker or a filter causes.
const FRAME_BLOCKED = "200500";

/** Turnstile's error code as a reason a person can act on. */
export function checkFailureFor(code: unknown): CheckFailure {
  return String(code ?? "") === FRAME_BLOCKED ? "blocked" : "failed";
}

const ADVICE: Record<CheckFailure, string> = {
  blocked:
    "The human check could not load. Switch off any ad blocker or VPN for this page, then reload it.",
  unsupported:
    "This browser cannot run the human check. Please open this page in an up-to-date browser.",
  slow: "The human check is taking too long. Check your connection, then press Reserve again.",
  failed:
    "We could not confirm that you are human. Press Reserve to try again, or open this page in another browser.",
};

/** The check named as the fault, with the way round it when there is one. */
export function checkFailedMessage(
  reason: CheckFailure,
  googleSignIn: boolean,
): string {
  const skip = googleSignIn
    ? " Signing in with Google above skips this check."
    : "";
  return `${ADVICE[reason]}${skip}`;
}
