import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRequest, params, resetApp } from "../helpers/app";
import { settled } from "../helpers/after";
import { PARTNER_KEY, PARTNER_SPACES } from "../helpers/fixtures";

// The real mailer runs; only Resend itself is stubbed, so the email is what a guest gets.
const send = vi.fn().mockResolvedValue({ data: { id: "em_1" }, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));
vi.mock("@/lib/slack", () => ({
  postReservationToSlack: vi.fn().mockResolvedValue("sent"),
}));

const DAY = "2026-07-20";

beforeEach(() => {
  send.mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-16T12:00:00"));
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("PARTNER_API_KEY", PARTNER_KEY);
  vi.stubEnv("PARTNER_SPACES", PARTNER_SPACES);
  resetApp();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function reserve(ref: string, body: Record<string, unknown> = {}) {
  const route = await import("@/app/api/partner/reservations/[ref]/route");
  return settled(
    route.PUT(
      makeRequest(`/api/partner/reservations/${ref}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${PARTNER_KEY}` },
        body: {
          space: "call-booth",
          startsAt: `${DAY}T10:00`,
          endsAt: `${DAY}T11:00`,
          fullName: "Ada Lovelace",
          email: "ada@example.com",
          ...body,
        },
      }),
      params({ ref }),
    ),
  );
}

type Sent = {
  to: string[];
  subject: string;
  html: string;
  attachments?: { filename: string; content: Buffer }[];
};
const sent = (call = 0) => send.mock.calls[call][0] as Sent;

describe("the confirmation a partner's reservation sends", () => {
  it("tells the guest which booth is theirs and when", async () => {
    const res = await reserve("b-1");
    expect(res.status).toBe(201);
    expect(send).toHaveBeenCalledTimes(1);
    expect(sent().to).toEqual(["ada@example.com"]);
    expect(sent().subject).toContain("Your Booth 1 reservation is confirmed");
    expect(sent().html).toContain("Hi Ada,");
    expect(sent().html).toContain("Your meeting booth is reserved.");
  });

  it("carries the calendar file and the guest's own cancel link", async () => {
    const { reservation } = await (await reserve("b-1")).json();
    const [file] = sent().attachments!;
    expect(file.filename).toBe("booth-reservation.ics");
    expect(file.content.toString("utf8")).toContain(`UID:${reservation.id}@`);
    expect(sent().html).toContain("Cancel this reservation");
    expect(sent().html).toContain("/cancel?token=");
  });

  it("names the space the interview room maps to", async () => {
    await reserve("b-2", { space: "interview-room" });
    expect(sent().subject).toContain("Your Booth 3 reservation is confirmed");
  });

  it("sends nothing for a guest without an address, or when asked again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await reserve("b-1", { email: undefined });
    expect(send).not.toHaveBeenCalled();
    await reserve("b-2");
    await reserve("b-2");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps the reservation when Resend refuses the email", async () => {
    send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await reserve("b-1");
    expect(res.status).toBe(201);
    const db = await import("@/lib/db");
    expect(db.queryReservations({}).reservations[0].status).toBe("confirmed");
  });
});
