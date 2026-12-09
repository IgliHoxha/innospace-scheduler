// Proof a booking came from a browser; either key unset skips the check.
import { optionalEnv } from "./env-app";

const VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify" as const;

/** Both halves are needed: a widget nobody verifies is theatre. */
export function turnstileEnabled(): boolean {
  return (
    !!optionalEnv("TURNSTILE_SITE_KEY") && !!optionalEnv("TURNSTILE_SECRET_KEY")
  );
}

/** Only when the pair is complete, so no unenforced widget shows. */
export function turnstileSiteKey(): string | undefined {
  return turnstileEnabled() ? optionalEnv("TURNSTILE_SITE_KEY") : undefined;
}

/** Verify with Cloudflare, failing closed: any error is not verified. */
export async function verifyTurnstile(
  token: unknown,
  ip?: string,
): Promise<boolean> {
  const secret = optionalEnv("TURNSTILE_SECRET_KEY");
  if (!secret) return true; // switched off: nothing to verify against
  // Logged here, since a missing token never reaches siteverify to leave a trace.
  if (typeof token !== "string" || !token) {
    console.warn(
      "[turnstile] booking rejected: no widget token in the request",
    );
    return false;
  }

  const form = new URLSearchParams({ secret, response: token });
  // Binds the token to the client that solved it, blunting a stolen one.
  if (ip && ip !== "unknown") form.set("remoteip", ip);

  try {
    const res = await fetch(VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
    });
    if (!res.ok) {
      console.error("[turnstile] siteverify HTTP", res.status);
      return false;
    }
    const data = (await res.json()) as {
      success?: unknown;
      "error-codes"?: unknown;
    } | null;
    if (data?.success === true) return true;
    // Cloudflare's reason is the only trace a refused guest leaves.
    console.warn("[turnstile] token refused:", data?.["error-codes"] ?? data);
    return false;
  } catch (err) {
    console.error("[turnstile] siteverify failed:", err);
    return false;
  }
}
