import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminToken, makeRequest, params, resetApp } from "../helpers/app";
import { settled } from "../helpers/after";
import { PARTNER_KEY, PARTNER_SPACES } from "../helpers/fixtures";

vi.mock("@/lib/email", () => ({
  sendReservationEmail: vi.fn().mockResolvedValue("sent"),
}));

vi.mock("@/lib/slack", () => ({
  postReservationToSlack: vi.fn().mockResolvedValue("sent"),
}));

type Route = typeof import("@/app/api/partner/reservations/[ref]/route");
type Db = typeof import("@/lib/db");
type Email = typeof import("@/lib/email");
type Slack = typeof import("@/lib/slack");
let route: Route;
let db: Db;
let email: Email;
let slack: Slack;

const TODAY = "2026-07-16";
const DAY = "2026-07-20";
const at = (t: string) => `${DAY}T${t}`;
const KEY = { authorization: `Bearer ${PARTNER_KEY}` };

const booking = (over: Record<string, unknown> = {}) => ({
  space: "call-booth",
  startsAt: at("10:00"),
  endsAt: at("11:00"),
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  ...over,
});

const put = (
  ref: string,
  body: unknown = booking(),
  headers: Record<string, string> = KEY,
) =>
  route.PUT(
    makeRequest(`/api/partner/reservations/${ref}`, {
      method: "PUT",
      body,
      headers,
    }),
    params({ ref }),
  );

const del = (ref: string, headers: Record<string, string> = KEY) =>
  route.DELETE(
    makeRequest(`/api/partner/reservations/${ref}`, {
      method: "DELETE",
      headers,
    }),
    params({ ref }),
  );

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
  vi.stubEnv("PARTNER_API_KEY", PARTNER_KEY);
  vi.stubEnv("PARTNER_SPACES", PARTNER_SPACES);
  resetApp();
  db = await import("@/lib/db");
  email = await import("@/lib/email");
  slack = await import("@/lib/slack");
  route = await import("@/app/api/partner/reservations/[ref]/route");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("who may call", () => {
  it("401s without the key, with a wrong one, and with an admin session in its place", async () => {
    for (const res of [
      await put("b-1", booking(), {}),
      await put("b-1", booking(), { authorization: "Bearer wrong" }),
      await put("b-1", booking(), { authorization: PARTNER_KEY }),
      await del("b-1", {}),
      await del("b-1", { authorization: "Bearer wrong" }),
      await route.PUT(
        makeRequest("/api/partner/reservations/b-1", {
          method: "PUT",
          body: booking(),
          token: adminToken(),
        }),
        params({ ref: "b-1" }),
      ),
    ]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: "Unauthorized" });
    }
    expect(db.queryReservations({}).total).toBe(0);
  });

  it("401s everyone while no key is set, the right key included", async () => {
    vi.stubEnv("PARTNER_API_KEY", "");
    expect((await put("b-1")).status).toBe(401);
    expect((await del("b-1")).status).toBe(401);
  });

  it("needs no Origin and is not stopped by the origin gate", async () => {
    vi.stubEnv("ALLOWED_ORIGINS", "https://app.test");
    expect((await put("b-1")).status).toBe(201);
  });
});

describe("PUT reserves", () => {
  it("201s a confirmed reservation in the first booth and names it", async () => {
    const res = await put("b-1", booking({ note: "Website booking" }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json).toMatchObject({
      ok: true,
      created: true,
      booth: "Booth 1",
      reservation: {
        boothId: "booth-1",
        status: "confirmed",
        ref: "b-1",
        startsAt: at("10:00"),
        endsAt: at("11:00"),
        fullName: "Ada Lovelace",
        email: "ada@example.com",
        note: "Website booking",
      },
    });
    expect(db.getReservation(json.reservation.id)?.status).toBe("confirmed");
  });

  it("emails the guest their confirmation and tells Slack, once each", async () => {
    await settled(put("b-1"));
    expect(email.sendReservationEmail).toHaveBeenCalledTimes(1);
    expect(email.sendReservationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: "b-1",
        boothId: "booth-1",
        email: "ada@example.com",
        status: "confirmed",
      }),
      "confirmed",
    );
    expect(slack.postReservationToSlack).toHaveBeenCalledTimes(1);
    expect(slack.postReservationToSlack).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "b-1", boothId: "booth-1" }),
      "confirmed",
      expect.any(Function),
    );
  });

  it("answers before the email is away, so the partner never waits on the mailer", async () => {
    let deliver: (outcome: "sent") => void = () => {};
    vi.mocked(email.sendReservationEmail).mockImplementationOnce(
      () => new Promise((resolve) => (deliver = resolve)),
    );
    const res = await put("b-1");
    expect(res.status).toBe(201);
    expect(slack.postReservationToSlack).not.toHaveBeenCalled();
    deliver("sent");
    await settled(Promise.resolve());
    expect(slack.postReservationToSlack).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["refuses", () => Promise.resolve("failed" as const)],
    ["throws", () => Promise.reject(new Error("mailer down"))],
  ])(
    "keeps the reservation and still tells Slack when the mailer %s",
    async (_how, answer) => {
      vi.mocked(email.sendReservationEmail).mockImplementationOnce(answer);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await settled(put("b-1"));
      expect(res.status).toBe(201);
      const { reservation } = await res.json();
      expect(db.getReservation(reservation.id)?.status).toBe("confirmed");
      expect(slack.postReservationToSlack).toHaveBeenCalledTimes(1);
      logged.mockRestore();
    },
  );

  it("emails the guest again when a given-back booking reserves anew", async () => {
    await settled(put("b-1"));
    await settled(del("b-1"));
    await settled(put("b-1"));
    expect(email.sendReservationEmail).toHaveBeenCalledTimes(2);
  });

  it("confirms a stay longer than the approval limit, far past the booking window, off the step grid", async () => {
    const res = await put(
      "b-1",
      booking({ startsAt: "2026-12-01T09:07", endsAt: "2026-12-01T17:33" }),
    );
    expect(res.status).toBe(201);
    expect((await res.json()).reservation.status).toBe("confirmed");
  });

  it("gives the next booking the quieter booth, and the room its own", async () => {
    expect((await (await put("b-1")).json()).booth).toBe("Booth 1");
    expect(
      (
        await (
          await put(
            "b-2",
            booking({ startsAt: at("14:00"), endsAt: at("15:00") }),
          )
        ).json()
      ).booth,
    ).toBe("Booth 2");
    expect(
      (await (await put("b-3", booking({ space: "interview-room" }))).json())
        .booth,
    ).toBe("Booth 3");
  });

  it("409s when every booth of the space is taken, naming how many", async () => {
    await put("b-1");
    await put("b-2");
    const res = await put("b-3");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "None of the 2 spaces is free at that time.",
    });
    expect(db.queryReservations({}).total).toBe(2);
  });

  it("409s for the one room by its name", async () => {
    await put("b-1", booking({ space: "interview-room" }));
    const res = await put(
      "b-2",
      booking({
        space: "interview-room",
        startsAt: at("10:30"),
        endsAt: at("12:00"),
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      "Booth 3 is already reserved at that time.",
    );
  });

  it("200s the same reservation when asked again, and tells Slack nothing more", async () => {
    const first = await (await settled(put("b-1"))).json();
    const res = await settled(put("b-1"));
    expect(res.status).toBe(200);
    const again = await res.json();
    expect(again.created).toBe(false);
    expect(again.reservation.id).toBe(first.reservation.id);
    expect(again.booth).toBe("Booth 1");
    expect(db.queryReservations({}).total).toBe(1);
    expect(email.sendReservationEmail).toHaveBeenCalledTimes(1);
    expect(slack.postReservationToSlack).toHaveBeenCalledTimes(1);
  });

  it("takes a booking with a name alone", async () => {
    const res = await put("b-1", booking({ email: undefined }));
    expect(res.status).toBe(201);
    expect((await res.json()).reservation.email).toBeUndefined();
  });

  it("400s a bad reference, an unknown space, bad times and nobody named", async () => {
    const cases: [Promise<Response>, string][] = [
      [put("a b"), "Invalid reference."],
      [put("x".repeat(65)), "Invalid reference."],
      [put("b-1", booking({ space: "event-room" })), "Unknown space."],
      [put("b-1", booking({ space: undefined })), "Unknown space."],
      [put("b-1", "not an object"), "Unknown space."],
      [
        put("b-1", booking({ startsAt: DAY, endsAt: DAY })),
        "The start and the end must be YYYY-MM-DDTHH:MM on the same day.",
      ],
      [
        put("b-1", booking({ endsAt: "2026-07-21T01:00" })),
        "The start and the end must be YYYY-MM-DDTHH:MM on the same day.",
      ],
      [
        put("b-1", booking({ endsAt: at("09:00") })),
        "The end time must be after the start time.",
      ],
      [
        put(
          "b-1",
          booking({ startsAt: `${TODAY}T09:00`, endsAt: `${TODAY}T10:00` }),
        ),
        "That time has already passed.",
      ],
      [
        put("b-1", booking({ fullName: " ", email: undefined })),
        "A name or an email is required.",
      ],
      [
        put("b-1", booking({ email: "ada@" })),
        "That email address is not valid.",
      ],
    ];
    for (const [pending, error] of cases) {
      const res = await pending;
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error });
    }
    expect(db.queryReservations({}).total).toBe(0);
  });

  it("400s every space while PARTNER_SPACES is unset", async () => {
    vi.stubEnv("PARTNER_SPACES", "");
    const res = await put("b-1");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Unknown space.");
  });

  it("reserves a booking that is under way", async () => {
    const res = await put(
      "b-1",
      booking({ startsAt: `${TODAY}T11:00`, endsAt: `${TODAY}T13:00` }),
    );
    expect(res.status).toBe(201);
  });
});

describe("DELETE gives the space back", () => {
  it("cancels the reservation, frees the slot, emails nobody and tells Slack", async () => {
    const made = await (await settled(put("b-1"))).json();
    vi.mocked(email.sendReservationEmail).mockClear();
    vi.mocked(slack.postReservationToSlack).mockClear();

    const res = await settled(del("b-1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, cancelled: 1 });
    expect(db.getReservation(made.reservation.id)?.status).toBe("cancelled");
    expect(db.reservedRanges("booth-1", DAY)).toEqual([]);
    expect(email.sendReservationEmail).not.toHaveBeenCalled();
    expect(slack.postReservationToSlack).toHaveBeenCalledWith(
      expect.objectContaining({ id: made.reservation.id }),
      "cancelled",
      expect.any(Function),
      "admin",
    );
  });

  it("200s with nothing cancelled for a ref that holds nothing", async () => {
    const res = await settled(del("never-made"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, cancelled: 0 });
    expect(slack.postReservationToSlack).not.toHaveBeenCalled();
  });

  it("400s a bad reference", async () => {
    const res = await del("a b");
    expect(res.status).toBe(400);
  });

  it("lets the same booking reserve again afterwards", async () => {
    await put("b-1");
    await del("b-1");
    const res = await put("b-1");
    expect(res.status).toBe(201);
    expect((await res.json()).booth).toBe("Booth 1");
  });
});
