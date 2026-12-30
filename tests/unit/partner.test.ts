import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPartner,
  isPartnerRef,
  partnerBooths,
  partnerGuest,
  partnerTimesProblem,
  tellPartnerCancelled,
  TIMES_SHAPE_MESSAGE,
} from "@/lib/partner";
import {
  END_BEFORE_START_MESSAGE,
  TIME_PASSED_MESSAGE,
} from "@/lib/reservation-rules";
import { MAX_NAME, MAX_NOTE, MAX_REF, type Reservation } from "@/lib/types";
import {
  PARTNER_CANCEL_URL,
  PARTNER_KEY,
  PARTNER_SPACES,
} from "../helpers/fixtures";

afterEach(() => vi.unstubAllEnvs());

describe("isPartner", () => {
  it("refuses everyone while no key is set", () => {
    expect(isPartner(`Bearer ${PARTNER_KEY}`)).toBe(false);
    expect(isPartner("Bearer ")).toBe(false);
    expect(isPartner(null)).toBe(false);
  });

  it("accepts the key as a bearer and nothing else", () => {
    vi.stubEnv("PARTNER_API_KEY", PARTNER_KEY);
    expect(isPartner(`Bearer ${PARTNER_KEY}`)).toBe(true);
    expect(isPartner(PARTNER_KEY)).toBe(false);
    expect(isPartner(`Basic ${PARTNER_KEY}`)).toBe(false);
    expect(isPartner(`Bearer ${PARTNER_KEY}x`)).toBe(false);
    expect(isPartner(`Bearer ${PARTNER_KEY.slice(1)}`)).toBe(false);
    expect(isPartner("")).toBe(false);
    expect(isPartner(null)).toBe(false);
  });

  it("treats a blank key as no key", () => {
    vi.stubEnv("PARTNER_API_KEY", "   ");
    expect(isPartner("Bearer    ")).toBe(false);
  });
});

describe("isPartnerRef", () => {
  it("takes what an id is made of", () => {
    expect(isPartnerRef("3f1c2d9e-8a55-4c0e-9d2a-0b6f7c1e2a44")).toBe(true);
    expect(isPartnerRef("booking_42")).toBe(true);
    expect(isPartnerRef("a".repeat(MAX_REF))).toBe(true);
  });

  it("refuses an empty, oversized or oddly spelled one", () => {
    expect(isPartnerRef("")).toBe(false);
    expect(isPartnerRef(undefined)).toBe(false);
    expect(isPartnerRef("a".repeat(MAX_REF + 1))).toBe(false);
    expect(isPartnerRef("a b")).toBe(false);
    expect(isPartnerRef("a/b")).toBe(false);
    expect(isPartnerRef("a%")).toBe(false);
  });
});

describe("partnerBooths", () => {
  it("knows no space while PARTNER_SPACES is unset", () => {
    expect(partnerBooths("call-booth")).toEqual([]);
  });

  it("lists a space's booths in the order given", () => {
    vi.stubEnv("PARTNER_SPACES", PARTNER_SPACES);
    expect(partnerBooths("call-booth")).toEqual(["booth-1", "booth-2"]);
    expect(partnerBooths("interview-room")).toEqual(["booth-3"]);
    expect(partnerBooths("event-room")).toEqual([]);
    expect(partnerBooths("")).toEqual([]);
  });

  it("keeps the listed order, tolerates spaces and drops a booth that does not exist", () => {
    vi.stubEnv(
      "PARTNER_SPACES",
      " call-booth : booth-2 | ghost | booth-1 , , interview-room:",
    );
    expect(partnerBooths("call-booth")).toEqual(["booth-2", "booth-1"]);
    expect(partnerBooths("interview-room")).toEqual([]);
  });
});

describe("partnerTimesProblem", () => {
  const NOW = "2026-07-16T12:00";
  const D = "2026-07-20";

  it("passes a range on one day, on or off the step grid and any length", () => {
    expect(partnerTimesProblem(`${D}T10:00`, `${D}T11:00`, NOW)).toBe("");
    expect(partnerTimesProblem(`${D}T10:07`, `${D}T10:08`, NOW)).toBe("");
    expect(partnerTimesProblem(`${D}T00:00`, `${D}T23:59`, NOW)).toBe("");
    // Months ahead: the booking window is the partner's own to keep.
    expect(
      partnerTimesProblem("2027-03-01T09:00", "2027-03-01T17:00", NOW),
    ).toBe("");
  });

  it("refuses a malformed time or a range across two days", () => {
    for (const [from, to] of [
      ["", `${D}T11:00`],
      [`${D}T10:00`, ""],
      [D, D],
      [`${D}T25:00`, `${D}T26:00`],
      [`${D}T10:00:00`, `${D}T11:00:00`],
      [`${D}T22:00`, "2026-07-21T01:00"],
    ]) {
      expect(partnerTimesProblem(from, to, NOW)).toBe(TIMES_SHAPE_MESSAGE);
    }
  });

  it("refuses an end at or before the start", () => {
    expect(partnerTimesProblem(`${D}T11:00`, `${D}T11:00`, NOW)).toBe(
      END_BEFORE_START_MESSAGE,
    );
    expect(partnerTimesProblem(`${D}T11:00`, `${D}T10:00`, NOW)).toBe(
      END_BEFORE_START_MESSAGE,
    );
  });

  it("refuses a range already over, but not one under way", () => {
    expect(
      partnerTimesProblem("2026-07-16T10:00", "2026-07-16T12:00", NOW),
    ).toBe(TIME_PASSED_MESSAGE);
    expect(
      partnerTimesProblem("2026-07-15T10:00", "2026-07-15T11:00", NOW),
    ).toBe(TIME_PASSED_MESSAGE);
    expect(
      partnerTimesProblem("2026-07-16T11:00", "2026-07-16T12:01", NOW),
    ).toBe("");
  });
});

describe("partnerGuest", () => {
  it("takes a name and an email, trimmed and the email lower-cased", () => {
    expect(
      partnerGuest({ fullName: "  Ada Lovelace ", email: " Ada@Example.com " }),
    ).toEqual({
      ok: true,
      guest: {
        fullName: "Ada Lovelace",
        email: "ada@example.com",
        note: undefined,
      },
    });
  });

  it("takes either one alone", () => {
    expect(partnerGuest({ fullName: "Ada" })).toEqual({
      ok: true,
      guest: { fullName: "Ada", email: undefined, note: undefined },
    });
    expect(partnerGuest({ email: "ada@example.com" })).toEqual({
      ok: true,
      guest: { fullName: undefined, email: "ada@example.com", note: undefined },
    });
  });

  it("refuses a body naming nobody", () => {
    for (const body of [{}, { fullName: "  " }, { fullName: 7, email: null }]) {
      expect(partnerGuest(body)).toEqual({
        ok: false,
        error: "A name or an email is required.",
      });
    }
  });

  it("refuses an email that is not one", () => {
    for (const email of ["ada", "ada@", "ada@example", "a b@example.com"]) {
      expect(partnerGuest({ fullName: "Ada", email })).toEqual({
        ok: false,
        error: "That email address is not valid.",
      });
    }
  });

  it("caps the name and the note", () => {
    const res = partnerGuest({
      fullName: "n".repeat(MAX_NAME + 20),
      note: ` ${"x".repeat(MAX_NOTE + 20)} `,
    });
    expect(res.ok && res.guest.fullName).toHaveLength(MAX_NAME);
    expect(res.ok && res.guest.note).toHaveLength(MAX_NOTE);
  });
});

describe("tellPartnerCancelled", () => {
  const held = (ref?: string): Reservation => ({
    id: `r-${ref ?? "own"}`,
    createdAt: "2026-07-16T10:00:00.000Z",
    updatedAt: "2026-07-16T10:00:00.000Z",
    status: "cancelled",
    boothId: "booth-1",
    startsAt: "2026-07-20T10:00",
    endsAt: "2026-07-20T11:00",
    ref,
  });

  const stub = (answer: unknown = { ok: true, status: 200 }) => {
    const fetchMock = vi.fn().mockResolvedValue(answer);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PARTNER_API_KEY", PARTNER_KEY);
    vi.stubEnv("PARTNER_CANCEL_URL", PARTNER_CANCEL_URL);
    return fetchMock;
  };

  afterEach(() => vi.unstubAllGlobals());

  it("posts the booking's id under the key, saying who cancelled", async () => {
    const fetchMock = stub();
    await tellPartnerCancelled([held("b-1")], "guest");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${PARTNER_CANCEL_URL}/b-1`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${PARTNER_KEY}`);
    expect(JSON.parse(init.body)).toEqual({ by: "guest" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads a URL that ends in a slash the same way", async () => {
    const fetchMock = stub();
    vi.stubEnv("PARTNER_CANCEL_URL", `${PARTNER_CANCEL_URL}//`);
    await tellPartnerCancelled([held("b-1")], "admin");
    expect(fetchMock.mock.calls[0][0]).toBe(`${PARTNER_CANCEL_URL}/b-1`);
  });

  it("calls once for each booking, and never for a reservation without one", async () => {
    const fetchMock = stub();
    await tellPartnerCancelled(
      [held("b-1"), held(), held("b-1"), held("b-2")],
      "guest",
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${PARTNER_CANCEL_URL}/b-1`,
      `${PARTNER_CANCEL_URL}/b-2`,
    ]);
  });

  it("never puts a reference that is not an id into the address", async () => {
    const fetchMock = stub();
    await tellPartnerCancelled([held("../login"), held("a b")], "guest");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calls nobody without the URL or without the key", async () => {
    const fetchMock = stub();
    vi.stubEnv("PARTNER_CANCEL_URL", "");
    await tellPartnerCancelled([held("b-1")], "guest");
    vi.stubEnv("PARTNER_CANCEL_URL", PARTNER_CANCEL_URL);
    vi.stubEnv("PARTNER_API_KEY", "");
    await tellPartnerCancelled([held("b-1")], "guest");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs a refusal or a dead line and goes on to the next booking", async () => {
    const fetchMock = stub();
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      tellPartnerCancelled([held("b-1"), held("b-2"), held("b-3")], "guest"),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
