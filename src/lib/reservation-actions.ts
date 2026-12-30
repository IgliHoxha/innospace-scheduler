// The dashboard's approve, cancel and delete, shared with the Telegram replies.
import { after } from "next/server";
import { getReservation, updateReservationStatus } from "./db";
import { sendReservationEmail, type EmailOutcome } from "./email";
import { boothName } from "./booths";
import { tellPartnerCancelled } from "./partner";
import { postReservationToSlack } from "./slack";
import {
  isActiveStatus,
  type Reservation,
  type ReservationStatus,
} from "./types";

export interface StatusChange {
  reservation: Reservation;
  /** "skipped" also covers a delete, which emails nobody. */
  email: EmailOutcome;
}

/** Null for a missing id; a failed email or Slack post never undoes the change. */
export async function changeReservationStatus(
  id: string,
  status: ReservationStatus,
  emailBody?: string,
): Promise<StatusChange | null> {
  // Read first to tell an approval from a re-confirm; sync calls cannot interleave.
  const before = getReservation(id);
  const reservation = updateReservationStatus(id, status);
  if (!reservation) return null;

  let email: EmailOutcome = "skipped";
  if (status === "confirmed" || status === "cancelled") {
    try {
      email = await sendReservationEmail(reservation, status, emailBody);
    } catch (err) {
      console.error("[reservations] status email failed:", err);
      email = "failed";
    }
  }

  // Announced when made, so only a verdict is news; sent after the admin's answer.
  if (status === "cancelled") {
    after(() =>
      postReservationToSlack(reservation, "cancelled", boothName, "admin"),
    );
  } else if (status === "confirmed" && before?.status === "pending") {
    after(() => postReservationToSlack(reservation, "approved", boothName));
  }

  // A partner's booking follows its space out, whether cancelled or deleted here.
  if (before && isActiveStatus(before.status) && !isActiveStatus(status)) {
    after(() => tellPartnerCancelled([reservation], "admin"));
  }

  return { reservation, email };
}
