// The partner API: another of the owner's services reserving with a key where a person has a session. Server only.
import { safeEqual } from "./auth";
import { isBoothId } from "./booths";
import { dateOf, isDateTime } from "./datetime";
import { optionalEnv } from "./env-app";
import { isValidEmail } from "./guest";
import {
  END_BEFORE_START_MESSAGE,
  TIME_PASSED_MESSAGE,
} from "./reservation-rules";
import {
  MAX_EMAIL,
  MAX_NAME,
  MAX_NOTE,
  MAX_REF,
  type Reservation,
} from "./types";

const BEARER = /^Bearer (\S+)$/;
const REF = /^[A-Za-z0-9_-]+$/;

/** False for every caller while no key is set, so the routes fail closed. */
export function isPartner(authorization: string | null): boolean {
  const expected = optionalEnv("PARTNER_API_KEY");
  const given = BEARER.exec(authorization ?? "")?.[1];
  return !!expected && !!given && safeEqual(given, expected);
}

/** A reference is the partner's own booking id, so it is held to what an id is made of. */
export function isPartnerRef(ref: string | undefined): ref is string {
  return !!ref && ref.length <= MAX_REF && REF.test(ref);
}

/** The booths a space may land in, in the order PARTNER_SPACES ("space:id|id,space:id") lists them. */
export function partnerBooths(space: string): string[] {
  for (const part of (optionalEnv("PARTNER_SPACES") ?? "").split(",")) {
    const [name, ids] = part.split(":").map((s) => s.trim());
    if (!name || name !== space) continue;
    return (ids ?? "")
      .split("|")
      .map((id) => id.trim())
      .filter(isBoothId);
  }
  return [];
}

export const TIMES_SHAPE_MESSAGE =
  "The start and the end must be YYYY-MM-DDTHH:MM on the same day.";

/** Why a partner's times cannot be reserved, empty when they can; the grid, the window and the length limits are its own to keep. */
export function partnerTimesProblem(
  startsAt: string,
  endsAt: string,
  now: string,
): string {
  const sameDay =
    isDateTime(startsAt) &&
    isDateTime(endsAt) &&
    dateOf(startsAt) === dateOf(endsAt);
  if (!sameDay) return TIMES_SHAPE_MESSAGE;
  if (endsAt <= startsAt) return END_BEFORE_START_MESSAGE;
  // Under way still counts: an approval can land after the start.
  if (endsAt <= now) return TIME_PASSED_MESSAGE;
  return "";
}

export interface PartnerGuest {
  fullName?: string;
  email?: string;
  note?: string;
}

export type PartnerGuestResult =
  { ok: true; guest: PartnerGuest } | { ok: false; error: string };

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Who the reservation is for: a name, an email or both, as the partner's booking has them. */
export function partnerGuest(
  body: Record<string, unknown>,
): PartnerGuestResult {
  const fullName = text(body.fullName).slice(0, MAX_NAME);
  const email = text(body.email).toLowerCase();
  const note = text(body.note).slice(0, MAX_NOTE);
  if (!fullName && !email)
    return { ok: false, error: "A name or an email is required." };
  if (email && (email.length > MAX_EMAIL || !isValidEmail(email)))
    return { ok: false, error: "That email address is not valid." };
  return {
    ok: true,
    guest: {
      fullName: fullName || undefined,
      email: email || undefined,
      note: note || undefined,
    },
  };
}

// The partner's machine may have to boot first, so this is far longer than a notice's wait.
const NOTIFY_TIMEOUT_MS = 20_000;

/** Who cancelled it here, as the partner is told. */
export type PartnerCancelledBy = "guest" | "admin";

/** Tells the partner each of its bookings whose space was cancelled here; never throws, and calls nobody without PARTNER_CANCEL_URL and the key. */
export async function tellPartnerCancelled(
  cancelled: readonly Reservation[],
  by: PartnerCancelledBy,
): Promise<void> {
  const url = optionalEnv("PARTNER_CANCEL_URL")?.replace(/\/+$/, "");
  const key = optionalEnv("PARTNER_API_KEY");
  if (!url || !key) return;

  const refs = new Set(cancelled.map((r) => r.ref).filter(isPartnerRef));
  for (const ref of refs) {
    try {
      const res = await fetch(`${url}/${ref}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ by }),
        signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.error("[partner] cancel notice refused:", ref, res.status);
      }
    } catch (err) {
      console.error("[partner] cancel notice failed:", ref, err);
    }
  }
}
