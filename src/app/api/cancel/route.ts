import { NextRequest, NextResponse, after } from "next/server";
import {
  cancelSeriesFrom,
  getReservation,
  updateReservationStatus,
} from "@/lib/db";
import { verifyCancelToken, verifySeriesCancelToken } from "@/lib/auth";
import { jsonBody } from "@/lib/api-request";
import { jsonError } from "@/lib/api-response";
import { requireAllowedOrigin } from "@/lib/cors";
import { isActiveStatus } from "@/lib/types";
import { boothName } from "@/lib/booths";
import { nowDateTime } from "@/lib/datetime";
import { postReservationToSlack } from "@/lib/slack";
import { sendGuestCancellationEmail } from "@/lib/email";
import { tellPartnerCancelled } from "@/lib/partner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cancel from the emailed link; the token names one slot or series and dies with it. */
export async function POST(req: NextRequest) {
  const blocked = requireAllowedOrigin(req.headers);
  if (blocked) return blocked;

  const { token } = await jsonBody(req);
  const raw = typeof token === "string" ? token : undefined;

  const seriesId = verifySeriesCancelToken(raw);
  if (seriesId) {
    // Dates already under way stay: the person is in the booth.
    const cancelled = cancelSeriesFrom(seriesId, nowDateTime());
    // Sent once the guest has their answer: one email for every date, Slack one by one.
    after(async () => {
      if (cancelled.length > 0) await sendGuestCancellationEmail(cancelled);
      for (const r of cancelled) {
        await postReservationToSlack(r, "cancelled", boothName, "guest");
      }
      await tellPartnerCancelled(cancelled, "guest");
    });
    return NextResponse.json({
      ok: true,
      alreadyCancelled: cancelled.length === 0,
      cancelled: cancelled.length,
    });
  }

  const id = verifyCancelToken(raw);
  if (!id) {
    return jsonError("This cancellation link is no longer valid.", 400);
  }

  const existing = getReservation(id);
  if (!existing) {
    return jsonError("That reservation no longer exists.", 404);
  }

  // Already cancelled: success, so a double-click reads as done, not an error.
  if (!isActiveStatus(existing.status)) {
    return NextResponse.json({ ok: true, alreadyCancelled: true });
  }

  const reservation = updateReservationStatus(id, "cancelled");
  if (!reservation) {
    return jsonError("That reservation no longer exists.", 404);
  }

  // A receipt that also takes it off their calendar, then the channel; neither delays the answer.
  after(async () => {
    await sendGuestCancellationEmail([reservation]);
    await postReservationToSlack(reservation, "cancelled", boothName, "guest");
    await tellPartnerCancelled([reservation], "guest");
  });

  return NextResponse.json({ ok: true, alreadyCancelled: false });
}
