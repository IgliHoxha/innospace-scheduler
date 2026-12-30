import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminToken,
  insertReservation,
  makeRequest,
  memberToken,
  params,
  resetApp,
} from "../helpers/app";
import { settled } from "../helpers/after";
import {
  PARTNER_CANCEL_URL,
  PARTNER_KEY,
  PARTNER_SPACES,
} from "../helpers/fixtures";
import { createCancelToken } from "@/lib/auth";
import { epochMsOf } from "@/lib/datetime";

vi.mock("@/lib/email", () => ({
  sendReservationEmail: vi.fn().mockResolvedValue("sent"),
  sendGuestCancellationEmail: vi.fn().mockResolvedValue("sent"),
}));
vi.mock("@/lib/slack", () => ({
  postReservationToSlack: vi.fn().mockResolvedValue("sent"),
}));

type Db = typeof import("@/lib/db");
let db: Db;
let fetchMock: ReturnType<typeof vi.fn>;

const DAY = "2026-07-20";
const STARTS_AT = `${DAY}T10:00`;
const ENDS_AT = `${DAY}T11:00`;
const KEY = { authorization: `Bearer ${PARTNER_KEY}` };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-16T12:00:00"));
  vi.stubEnv("PARTNER_API_KEY", PARTNER_KEY);
  vi.stubEnv("PARTNER_SPACES", PARTNER_SPACES);
  vi.stubEnv("PARTNER_CANCEL_URL", PARTNER_CANCEL_URL);
  fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
  vi.stubGlobal("fetch", fetchMock);
  resetApp();
  db = await import("@/lib/db");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A reservation the partner made for its booking `ref`, as its PUT leaves it. */
async function reserve(ref: string): Promise<string> {
  const route = await import("@/app/api/partner/reservations/[ref]/route");
  const res = await settled(
    route.PUT(
      makeRequest(`/api/partner/reservations/${ref}`, {
        method: "PUT",
        headers: KEY,
        body: {
          space: "call-booth",
          startsAt: STARTS_AT,
          endsAt: ENDS_AT,
          fullName: "Ada Lovelace",
          email: "ada@example.com",
        },
      }),
      params({ ref }),
    ),
  );
  return (await res.json()).reservation.id as string;
}

async function cancelByLink(id: string): Promise<Response> {
  const route = await import("@/app/api/cancel/route");
  const token = createCancelToken(id, epochMsOf(ENDS_AT));
  return settled(
    route.POST(makeRequest("/api/cancel", { method: "POST", body: { token } })),
  );
}

async function adminSets(id: string, status: string): Promise<Response> {
  const route = await import("@/app/api/reservations/[id]/route");
  return settled(
    route.PATCH(
      makeRequest(`/api/reservations/${id}`, {
        method: "PATCH",
        token: adminToken(),
        body: { status },
      }),
      params({ id }),
    ),
  );
}

const notice = (call = 0) => {
  const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  return {
    url,
    method: init.method,
    authorization: (init.headers as Record<string, string>).Authorization,
    body: JSON.parse(init.body as string) as { by: string },
  };
};

describe("a cancel made here reaches the partner", () => {
  it("tells it when the guest cancels by their emailed link", async () => {
    const id = await reserve("b-1");
    const res = await cancelByLink(id);
    expect(res.status).toBe(200);
    expect(db.getReservation(id)?.status).toBe("cancelled");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notice()).toEqual({
      url: `${PARTNER_CANCEL_URL}/b-1`,
      method: "POST",
      authorization: `Bearer ${PARTNER_KEY}`,
      body: { by: "guest" },
    });
  });

  it("tells it when the guest cancels on their bookings page", async () => {
    const id = await reserve("b-1");
    const route = await import("@/app/api/me/reservations/[id]/route");
    const res = await settled(
      route.DELETE(
        makeRequest(`/api/me/reservations/${id}`, {
          method: "DELETE",
          token: memberToken("Ada Lovelace", "ada@example.com"),
        }),
        params({ id }),
      ),
    );
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notice().url).toBe(`${PARTNER_CANCEL_URL}/b-1`);
    expect(notice().body).toEqual({ by: "guest" });
  });

  it.each(["cancelled", "deleted"])(
    "tells it when the admin sets the reservation to %s",
    async (status) => {
      const id = await reserve("b-1");
      expect((await adminSets(id, status)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(notice().url).toBe(`${PARTNER_CANCEL_URL}/b-1`);
      expect(notice().body).toEqual({ by: "admin" });
    },
  );

  it("tells it once: deleting what is already cancelled is no news", async () => {
    const id = await reserve("b-1");
    await adminSets(id, "cancelled");
    await adminSets(id, "deleted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says nothing when the admin confirms it again", async () => {
    const id = await reserve("b-1");
    await adminSets(id, "cancelled");
    fetchMock.mockClear();
    await adminSets(id, "confirmed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("what the partner is not told", () => {
  it("is not told of its own cancel, or the two would answer each other for ever", async () => {
    await reserve("b-1");
    const route = await import("@/app/api/partner/reservations/[ref]/route");
    const res = await settled(
      route.DELETE(
        makeRequest("/api/partner/reservations/b-1", {
          method: "DELETE",
          headers: KEY,
        }),
        params({ ref: "b-1" }),
      ),
    );
    expect(await res.json()).toEqual({ ok: true, cancelled: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is not told of a reservation that is not one of its bookings", async () => {
    const own = insertReservation(
      db,
      {
        boothId: "booth-2",
        startsAt: STARTS_AT,
        endsAt: ENDS_AT,
        fullName: "Grace Hopper",
        email: "grace@example.com",
      },
      "confirmed",
    );
    await cancelByLink(own.id);
    await adminSets(own.id, "deleted");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is told nothing while PARTNER_CANCEL_URL is unset", async () => {
    vi.stubEnv("PARTNER_CANCEL_URL", "");
    const id = await reserve("b-1");
    await cancelByLink(id);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a partner that cannot be reached", () => {
  it.each([
    ["refuses", () => Promise.resolve({ ok: false, status: 503 })],
    ["is down", () => Promise.reject(new Error("ECONNREFUSED"))],
  ])("still cancels here when it %s", async (_how, answer) => {
    fetchMock.mockImplementationOnce(answer);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await reserve("b-1");
    const res = await cancelByLink(id);
    expect(res.status).toBe(200);
    expect(db.getReservation(id)?.status).toBe("cancelled");
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
