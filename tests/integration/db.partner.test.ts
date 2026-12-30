import { beforeEach, describe, expect, it } from "vitest";
import { insertReservation, loadDb } from "../helpers/app";

type Db = Awaited<ReturnType<typeof loadDb>>;
let db: Db;

const D = "2026-07-16";
const at = (t: string) => `${D}T${t}`;
const BOOTHS = ["booth-1", "booth-2", "booth-3"];

const ask = (ref: string, start = "10:00", end = "11:00") => ({
  ref,
  startsAt: at(start),
  endsAt: at(end),
  fullName: "Ada Lovelace",
  email: "ada@example.com",
});

/** A member's own booking, to fill a booth. */
const fill = (boothId: string, start: string, end: string, who = "m") =>
  insertReservation(db, {
    boothId,
    startsAt: at(start),
    endsAt: at(end),
    fullName: who,
    email: `${who}-${boothId}-${start.replace(":", "")}@example.com`,
  });

beforeEach(async () => {
  db = await loadDb();
});

describe("reserveFirstFree", () => {
  it("confirms the first booth listed when the day is empty, and stores the ref", () => {
    const { reservation, created } = db.reserveFirstFree(BOOTHS, ask("b-1"));
    expect(created).toBe(true);
    expect(reservation).toMatchObject({
      boothId: "booth-1",
      status: "confirmed",
      ref: "b-1",
      startsAt: at("10:00"),
      endsAt: at("11:00"),
      fullName: "Ada Lovelace",
      email: "ada@example.com",
    });
    expect(db.getReservation(reservation.id)).toEqual(reservation);
    expect(db.reservedRanges("booth-1", D)).toHaveLength(1);
  });

  it("confirms whatever the length, where a member's would wait for approval", () => {
    const { reservation } = db.reserveFirstFree(
      BOOTHS,
      ask("long", "09:00", "17:00"),
    );
    expect(reservation.status).toBe("confirmed");
  });

  it("takes the free booth with the fewest bookings that day", () => {
    fill("booth-1", "14:00", "15:00");
    fill("booth-1", "15:00", "16:00");
    fill("booth-2", "14:00", "15:00");
    const { reservation } = db.reserveFirstFree(BOOTHS, ask("b-1"));
    expect(reservation.boothId).toBe("booth-3");
  });

  it("keeps the listed order between booths that are equally busy", () => {
    fill("booth-1", "14:00", "15:00");
    fill("booth-2", "14:00", "15:00");
    fill("booth-3", "14:00", "15:00");
    expect(
      db.reserveFirstFree(["booth-3", "booth-1", "booth-2"], ask("b-1"))
        .reservation.boothId,
    ).toBe("booth-3");
  });

  it("skips the quietest booth when it is taken at that time", () => {
    // booth-1 holds one booking, right on the slot; the others hold two each.
    fill("booth-1", "10:30", "11:30");
    fill("booth-2", "14:00", "15:00");
    fill("booth-2", "15:00", "16:00", "n");
    fill("booth-3", "14:00", "15:00");
    fill("booth-3", "15:00", "16:00", "n");
    fill("booth-3", "16:00", "17:00", "o");
    const { reservation } = db.reserveFirstFree(BOOTHS, ask("b-1"));
    expect(reservation.boothId).toBe("booth-2");
  });

  it("counts a pending booking as holding its slot", () => {
    insertReservation(
      db,
      {
        boothId: "booth-1",
        startsAt: at("10:00"),
        endsAt: at("11:00"),
        email: "p@example.com",
      },
      "pending",
    );
    expect(
      db.reserveFirstFree(["booth-1", "booth-2"], ask("b-1")).reservation
        .boothId,
    ).toBe("booth-2");
  });

  it("counts only that day's bookings and ignores cancelled ones", () => {
    const other = insertReservation(db, {
      boothId: "booth-1",
      startsAt: "2026-07-17T10:00",
      endsAt: "2026-07-17T11:00",
      email: "x@example.com",
    });
    expect(other.status).toBe("confirmed");
    const gone = fill("booth-1", "10:00", "11:00");
    db.updateReservationStatus(gone.id, "cancelled");
    expect(db.reserveFirstFree(BOOTHS, ask("b-1")).reservation.boothId).toBe(
      "booth-1",
    );
  });

  it("lets a slot that only touches another through (half-open)", () => {
    fill("booth-1", "09:00", "10:00");
    fill("booth-1", "11:00", "12:00", "n");
    expect(
      db.reserveFirstFree(["booth-1"], ask("b-1")).reservation.boothId,
    ).toBe("booth-1");
  });

  it("throws SlotUnavailableError when every booth is taken, and stores nothing", () => {
    fill("booth-1", "10:00", "11:00");
    fill("booth-2", "09:30", "10:30");
    expect(() =>
      db.reserveFirstFree(["booth-1", "booth-2"], ask("b-1")),
    ).toThrow(db.SlotUnavailableError);
    expect(db.queryReservations({}).total).toBe(2);
  });

  it("spreads the same person's bookings over the booths, with no one-booth-a-person rule", () => {
    const made = ["b-1", "b-2", "b-3"].map(
      (ref) => db.reserveFirstFree(BOOTHS, ask(ref)).reservation.boothId,
    );
    expect(made).toEqual(["booth-1", "booth-2", "booth-3"]);
    expect(() => db.reserveFirstFree(BOOTHS, ask("b-4"))).toThrow(
      db.SlotUnavailableError,
    );
  });

  it("hands back the reservation a ref already holds, making nothing new", () => {
    const first = db.reserveFirstFree(BOOTHS, ask("b-1"));
    const again = db.reserveFirstFree(BOOTHS, ask("b-1", "14:00", "15:00"));
    expect(again.created).toBe(false);
    expect(again.reservation).toEqual(first.reservation);
    expect(db.queryReservations({}).total).toBe(1);
  });

  it("reserves afresh for a ref whose earlier reservation was cancelled", () => {
    const first = db.reserveFirstFree(BOOTHS, ask("b-1"));
    db.cancelByRef("b-1");
    const again = db.reserveFirstFree(BOOTHS, ask("b-1"));
    expect(again.created).toBe(true);
    expect(again.reservation.id).not.toBe(first.reservation.id);
    expect(again.reservation.boothId).toBe("booth-1");
  });

  it("stores a booking that has a name or an email only", () => {
    const named = db.reserveFirstFree(BOOTHS, {
      ref: "n",
      startsAt: at("10:00"),
      endsAt: at("11:00"),
      fullName: "Ada",
    });
    expect(db.getReservation(named.reservation.id)?.email).toBeUndefined();
  });
});

describe("cancelByRef", () => {
  it("cancels what the ref holds and frees the slot", () => {
    const { reservation } = db.reserveFirstFree(["booth-1"], ask("b-1"));
    const gone = db.cancelByRef("b-1");
    expect(gone.map((r) => [r.id, r.status])).toEqual([
      [reservation.id, "cancelled"],
    ]);
    expect(db.reservedRanges("booth-1", D)).toEqual([]);
  });

  it("answers empty for an unknown ref and for one already cancelled", () => {
    expect(db.cancelByRef("nope")).toEqual([]);
    db.reserveFirstFree(["booth-1"], ask("b-1"));
    db.cancelByRef("b-1");
    expect(db.cancelByRef("b-1")).toEqual([]);
  });

  it("leaves other refs and the members' own bookings alone", () => {
    const mine = fill("booth-2", "10:00", "11:00");
    db.reserveFirstFree(["booth-1"], ask("b-1"));
    const kept = db.reserveFirstFree(["booth-3"], ask("b-2"));
    db.cancelByRef("b-1");
    expect(db.getReservation(mine.id)?.status).toBe("confirmed");
    expect(db.getReservation(kept.reservation.id)?.status).toBe("confirmed");
  });
});

describe("a member's booking", () => {
  it("carries no ref", () => {
    const r = fill("booth-1", "10:00", "11:00");
    expect(r.ref).toBeUndefined();
    expect(db.getReservation(r.id)?.ref).toBeUndefined();
  });

  it("is refused on a booth a partner holds", () => {
    db.reserveFirstFree(["booth-1"], ask("b-1"));
    expect(() => fill("booth-1", "10:30", "11:30")).toThrow(
      db.SlotUnavailableError,
    );
  });
});
