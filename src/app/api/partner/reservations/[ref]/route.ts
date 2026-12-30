import { NextRequest, NextResponse, after } from "next/server";
import { cancelByRef, reserveFirstFree, SlotUnavailableError } from "@/lib/db";
import { jsonBody } from "@/lib/api-request";
import { jsonError } from "@/lib/api-response";
import { boothName } from "@/lib/booths";
import { nowDateTime } from "@/lib/datetime";
import { sendReservationEmail } from "@/lib/email";
import {
  isPartner,
  isPartnerRef,
  partnerBooths,
  partnerGuest,
  partnerTimesProblem,
} from "@/lib/partner";
import { postReservationToSlack } from "@/lib/slack";
import type { Reservation } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ ref: string }> };

/** What a full space answers: the one room by name, several booths as a group. */
function takenMessage(boothIds: readonly string[]): string {
  return boothIds.length === 1
    ? `${boothName(boothIds[0])} is already reserved at that time.`
    : `None of the ${boothIds.length} spaces is free at that time.`;
}

/** The guest's confirmation and Slack's notice; a failed email undoes nothing, the space is already theirs. */
async function announce(reservation: Reservation): Promise<void> {
  try {
    await sendReservationEmail(reservation, "confirmed");
  } catch (err) {
    console.error("[partner] confirmation email failed:", err);
  }
  await postReservationToSlack(reservation, "confirmed", boothName);
}

/** A partner reserves a space for its own booking: confirmed at once, no bot check, the guest emailed. */
export async function PUT(req: NextRequest, { params }: Context) {
  if (!isPartner(req.headers.get("authorization"))) {
    return jsonError("Unauthorized", 401);
  }

  const { ref } = await params;
  if (!isPartnerRef(ref)) return jsonError("Invalid reference.", 400);

  const body = await jsonBody(req);
  const space = typeof body.space === "string" ? body.space : "";
  const boothIds = partnerBooths(space);
  if (!boothIds.length) return jsonError("Unknown space.", 400);

  const startsAt = typeof body.startsAt === "string" ? body.startsAt : "";
  const endsAt = typeof body.endsAt === "string" ? body.endsAt : "";
  const badTimes = partnerTimesProblem(startsAt, endsAt, nowDateTime());
  if (badTimes) return jsonError(badTimes, 400);

  const who = partnerGuest(body);
  if (!who.ok) return jsonError(who.error, 400);

  try {
    const { reservation, created } = reserveFirstFree(boothIds, {
      ...who.guest,
      ref,
      startsAt,
      endsAt,
    });
    // Announced once: asking again for the same booking makes nothing new.
    if (created) after(() => announce(reservation));
    return NextResponse.json(
      {
        ok: true,
        created,
        reservation,
        booth: boothName(reservation.boothId),
      },
      { status: created ? 201 : 200 },
    );
  } catch (err) {
    if (err instanceof SlotUnavailableError) {
      return jsonError(takenMessage(boothIds), 409);
    }
    console.error("[partner] reserving failed:", err);
    return jsonError("Could not create the reservation.", 400);
  }
}

/** A partner gives back what its booking held; nothing held is still a success. */
export async function DELETE(req: NextRequest, { params }: Context) {
  if (!isPartner(req.headers.get("authorization"))) {
    return jsonError("Unauthorized", 401);
  }

  const { ref } = await params;
  if (!isPartnerRef(ref)) return jsonError("Invalid reference.", 400);

  const cancelled = cancelByRef(ref);
  after(async () => {
    for (const r of cancelled) {
      await postReservationToSlack(r, "cancelled", boothName, "admin");
    }
  });
  return NextResponse.json({ ok: true, cancelled: cancelled.length });
}
