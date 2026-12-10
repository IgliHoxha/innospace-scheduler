import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reservation } from "@/lib/types";
import { verifyCancelToken, verifySeriesCancelToken } from "@/lib/auth";

// A shared `send` keeps the module's singleton client observable.
const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Email = typeof import("@/lib/email");
let email: Email;

const RESERVATION: Reservation = {
  id: "rs_1",
  fullName: "Ada",
  email: "ada@example.com",
  boothId: "booth-1",
  startsAt: "2026-07-16T09:30",
  endsAt: "2026-07-16T11:00",
  status: "confirmed",
  createdAt: "2026-07-01T10:00:00.000Z",
  updatedAt: "2026-07-01T10:00:00.000Z",
};

const htmlOf = (call: number = 0) => send.mock.calls[call][0].html as string;

async function reservationHtml(): Promise<string> {
  await email.sendReservationEmail(RESERVATION, "confirmed");
  return htmlOf();
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("RESEND_API_KEY", "re_test");
  email = await import("@/lib/email");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("email logo", () => {
  it("points at the versioned email asset, not the site logo", async () => {
    const html = await reservationHtml();
    expect(html).toContain(
      '<img src="https://scheduler.example.test/logo-mark.svg?v=6"',
    );
    // Gmail caches per source URL, so the version must survive any edit here.
    expect(html).not.toContain('/logo.svg"');
  });

  it("does not double the slash when APP_BASE_URL has a trailing one", async () => {
    vi.stubEnv("APP_BASE_URL", "https://staging.example.com/");
    expect(await reservationHtml()).toContain(
      'src="https://staging.example.com/logo-mark.svg?v=6"',
    );
  });

  it("carries width/height attributes so CSS-stripping clients size it", async () => {
    const html = await reservationHtml();
    expect(html).toContain('width="34" height="32"');
    expect(html).toContain("width:34px;height:32px");
  });

  it("falls back to the org name as alt text where the image is blocked", async () => {
    vi.stubEnv("BUSINESS_NAME", "Innospace Tirana");
    expect(await reservationHtml()).toContain('alt="Innospace Tirana"');
  });

  // Gmail cannot recolour inside an image, so only the mark ships as artwork.
  it("ships a teal-only mark asset with no wordmark and no media query", () => {
    const svg = readFileSync(
      join(process.cwd(), "public", "logo-mark.svg"),
      "utf8",
    );
    expect(svg).toContain(".cls-1{fill:#25bdad;}");
    expect(svg).not.toContain("cls-2");
    expect(svg).not.toContain("prefers-color-scheme");
  });

  it("is the hub's grey strip: the name in muted grey beside the credit floated right", async () => {
    const html = await reservationHtml();
    expect(html).toContain(
      '<div style="padding:14px 16px;background:#fafafa;border-top:1px solid #eee;color:#767676;font-size:12px;line-height:26px;overflow:hidden">',
    );
    const footer = html.slice(html.lastIndexOf("border-top:1px solid"));
    expect(footer).toMatch(
      /<a href="https:\/\/stackrover\.tech" style="float:right;/,
    );
    expect(footer).toContain("<span>Test Org</span>");
  });

  // The name wraps beside the pill before it drops under it, whatever size Gmail's app draws the text at.
  it("puts the credit first and keeps its words whole", async () => {
    const html = await reservationHtml();
    const footer = html.slice(html.lastIndexOf("border-top:1px solid"));
    expect(footer.indexOf("Created by")).toBeLessThan(
      footer.indexOf("<span>Test Org</span>"),
    );
    expect(footer).toContain("white-space:nowrap;border-radius");
  });

  // Gmail strips every flex property and would not spread justified blocks.
  it("is laid out by that one float alone", async () => {
    const html = await reservationHtml();
    const footer = html.slice(html.lastIndexOf("border-top:1px solid"));
    expect(footer).not.toContain("flex");
    expect(footer).not.toContain("justify");
    expect(footer.match(/float:/g)).toHaveLength(1);
  });

  // Dark mode keeps a tint's hue, so a plum-tinted grey comes back purple.
  it("draws the footer in neutral greys alone", async () => {
    const html = await reservationHtml();
    const footer = html.slice(html.lastIndexOf("border-top:1px solid"));
    const colours = footer.match(/#[0-9a-f]{6}\b/gi) ?? [];
    expect(colours.length).toBeGreaterThan(0);
    for (const hex of colours) {
      const [r, g, b] = [1, 3, 5].map((i) => hex.slice(i, i + 2).toLowerCase());
      expect([g, b], hex).toEqual([r, r]);
    }
  });

  it("credits Stack Rover with its mark at 18px and its name in bold", async () => {
    const html = await reservationHtml();
    expect(html).toContain(
      '<img src="https://scheduler.example.test/stackrover-mark.png?v=1" alt="" width="18" height="18"',
    );
    expect(html).toContain("Created by <strong>stackrover.tech</strong></a>");
  });

  it("ends every kind of email in the same strip", async () => {
    await email.sendReservationEmail(RESERVATION, "cancelled");
    await email.sendGuestCancellationEmail([RESERVATION]);
    for (const call of [0, 1]) {
      expect(htmlOf(call)).toContain(
        '<div style="padding:14px 16px;background:#fafafa;border-top:1px solid #eee;color:#767676;font-size:12px;line-height:26px;overflow:hidden">',
      );
      expect(htmlOf(call)).toContain("<span>Test Org</span>");
    }
  });

  it("names the website nowhere in the footer", async () => {
    vi.stubEnv("BUSINESS_WEBSITE_URL", "https://site.example.test");
    const html = await reservationHtml();
    const footer = html.slice(html.lastIndexOf("border-top:1px solid"));
    expect(footer).toContain("stackrover.tech");
    expect(footer).not.toContain("site.example.test");
    expect(html).not.toContain('href="https://site.example.test');
    expect(footer).not.toContain(" · ");
  });

  // Most mail apps will not draw an SVG image, so the credit's mark ships as a PNG.
  it("ships the credit mark as a real PNG", () => {
    const png = readFileSync(
      join(process.cwd(), "public", "stackrover-mark.png"),
    );
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(png.readUInt32BE(16)).toBe(88);
    expect(png.readUInt32BE(20)).toBe(88);
  });

  it("builds the header without a table, so the card is not split", async () => {
    const html = await reservationHtml();
    expect(html).not.toContain("<table");
    expect(html).toContain("display:inline-block;vertical-align:middle");
  });

  it("renders the wordmark as HTML text in neutral ink, not as artwork", async () => {
    const html = await reservationHtml();
    expect(html).toContain('<span style="font-weight:700">inno</span>');
    expect(html).toContain('<span style="font-weight:400">space</span>');
    expect(html).toContain("color:#000000");
    expect(html).toContain(">TIRANA<");
  });

  it("keeps the site logo a plain black wordmark", () => {
    const svg = readFileSync(join(process.cwd(), "public", "logo.svg"), "utf8");
    expect(svg).toContain(".cls-2{fill:#000000;}");
    expect(svg).not.toContain("prefers-color-scheme");
    expect(svg).not.toContain('class="bg"');
  });

  it("pins the site to a light colour scheme so native controls stay light", () => {
    const css = readFileSync(
      join(process.cwd(), "src", "app", "globals.css"),
      "utf8",
    );
    expect(css).toMatch(/color-scheme:\s*light/);
  });
});

describe("body copy colour", () => {
  // Inversion keeps hue and flips lightness, so plum ink comes back pink.
  it("inks paragraphs with a neutral black, never the brand plum", async () => {
    const html = await reservationHtml();
    expect(html).toContain("color:#000000;font-size:14px");
    expect(html).not.toContain("#524552");
  });

  it("keeps the saturated brand colour on links, which inverts cleanly", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "See https://example.com for details",
    );
    expect(htmlOf()).toContain(
      '<a href="https://example.com" style="color:#25bdad"',
    );
  });
});

describe("cancel link", () => {
  // It only renders while the slot is still ahead, so pin "now" before it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
  });
  afterEach(() => vi.useRealTimers());

  const tokenIn = (html: string) =>
    decodeURIComponent(/cancel\?token=([^"]+)/.exec(html)![1]);

  it("adds a cancel link to a confirmation", async () => {
    const html = await reservationHtml();
    expect(html).toContain("https://scheduler.example.test/cancel?token=");
    expect(html).toContain("Cancel this reservation");
  });

  it("signs the link for that one reservation", async () => {
    expect(verifyCancelToken(tokenIn(await reservationHtml()))).toBe("rs_1");
  });

  it("does not double the slash when APP_BASE_URL has a trailing one", async () => {
    vi.stubEnv("APP_BASE_URL", "https://staging.example.com/");
    expect(await reservationHtml()).toContain(
      'href="https://staging.example.com/cancel?token=',
    );
  });

  // Only one slash is the separator; the rest belong to the configured URL.
  it("strips a single trailing slash, leaving any others in place", async () => {
    vi.stubEnv("APP_BASE_URL", "https://staging.example.com//");
    const html = await reservationHtml();
    expect(html).toContain('href="https://staging.example.com//cancel?token=');
    expect(html).toContain(
      'src="https://staging.example.com//logo-mark.svg?v=6"',
    );
  });

  it("adds it to a pending request too: the slot is held, so it can be released", async () => {
    await email.sendReservationEmail(RESERVATION, "pending");
    expect(verifyCancelToken(tokenIn(htmlOf()))).toBe("rs_1");
  });

  it("omits it on a cancellation: there is nothing left to cancel", async () => {
    await email.sendReservationEmail(RESERVATION, "cancelled");
    expect(htmlOf()).not.toContain("/cancel?token=");
  });

  it("omits it once the reservation has already ended", async () => {
    vi.setSystemTime(new Date("2026-07-16T11:01:00"));
    expect(await reservationHtml()).not.toContain("/cancel?token=");
  });

  // Same inversion rule as the body copy: never the plum-tinted grey.
  it("inks the fine print neutral", async () => {
    expect(await reservationHtml()).toContain(
      'color:#767676;font-size:12px">Only you have this link',
    );
  });

  // Red, like the app's own cancel actions, so it reads as the one that undoes the booking.
  it("draws the cancel button solid red with a white label", async () => {
    expect(await reservationHtml()).toContain(
      "background:#b91c1c;background-image:linear-gradient(#b91c1c,#b91c1c);color:#ffffff;text-decoration:none",
    );
  });
});

describe("a weekly series email", () => {
  const week = (n: number): Reservation => ({
    ...RESERVATION,
    id: `rs_${n}`,
    seriesId: "series-1",
    startsAt: `2026-07-${16 + 7 * n}T09:30`,
    endsAt: `2026-07-${16 + 7 * n}T11:00`,
  });
  const series = [week(0), week(1), week(2)];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
  });
  afterEach(() => vi.useRealTimers());

  const tokenIn = (html: string) =>
    decodeURIComponent(/cancel\?token=([^"]+)/.exec(html)![1]);

  it("carries one link that cancels the whole series, not one per date", async () => {
    await email.sendReservationEmail(series[0], "confirmed", undefined, series);
    const html = htmlOf();
    expect(html).toContain("Cancel all remaining dates");
    expect(html).not.toContain("Cancel this reservation");
    expect(html.match(/cancel\?token=/g)).toHaveLength(1);
    expect(verifySeriesCancelToken(tokenIn(html))).toBe("series-1");
    expect(verifyCancelToken(tokenIn(html))).toBeNull();
  });

  it("lets that link live until the last date has ended", async () => {
    vi.setSystemTime(new Date("2026-07-30T10:00:00"));
    await email.sendReservationEmail(series[0], "confirmed", undefined, series);
    expect(htmlOf()).toContain("Cancel all remaining dates");
    vi.setSystemTime(new Date("2026-07-30T11:01:00"));
    send.mockClear();
    await email.sendReservationEmail(series[0], "confirmed", undefined, series);
    expect(htmlOf()).not.toContain("/cancel?token=");
  });

  it("lists every date and says weekly in the subject", async () => {
    await email.sendReservationEmail(series[0], "confirmed", undefined, series);
    const mail = send.mock.calls[0][0];
    expect(mail.subject).toBe(
      "Your Booth 1 weekly reservation is confirmed (3 dates)",
    );
    expect(mail.html).toContain("Thursday, 30 July 2026");
    expect(mail.html).toContain("every week from Thursday, 16 July 2026");
  });

  it("falls back to the single-booking email when the series holds one date", async () => {
    await email.sendReservationEmail(series[0], "confirmed", undefined, [
      series[0],
    ]);
    expect(htmlOf()).toContain("Cancel this reservation");
    expect(send.mock.calls[0][0].subject).toContain("is confirmed for");
  });

  it("keeps the edited body but still adds the series link", async () => {
    await email.sendReservationEmail(
      series[0],
      "confirmed",
      "See you every Thursday.",
      series,
    );
    expect(htmlOf()).toContain("See you every Thursday.");
    expect(htmlOf()).toContain("Cancel all remaining dates");
  });
});

describe("send guards", () => {
  it("skips sending when RESEND_API_KEY is unset", async () => {
    vi.resetModules();
    vi.stubEnv("RESEND_API_KEY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mod = await import("@/lib/email");
    await mod.sendReservationEmail(RESERVATION, "confirmed");
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("skips a reservation with no email address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await email.sendReservationEmail(
      { ...RESERVATION, email: undefined },
      "cancelled",
    );
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("linkified body", () => {
  it("links a bare email address in the brand colour, not Gmail's blue", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "Email: info@innospacetirana.com",
    );
    expect(htmlOf()).toContain(
      '<a href="mailto:info@innospacetirana.com" style="color:#25bdad">info@innospacetirana.com</a>',
    );
  });

  it("gives URLs and addresses the same colour", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "See https://maps.google.com/?q=x or mail info@innospacetirana.com",
    );
    const html = htmlOf();
    const colours = [
      ...html.matchAll(/<a href="[^"]*" style="color:(#[0-9a-f]{6})"/g),
    ].map((m) => m[1]);
    expect(colours.length).toBe(2);
    expect(new Set(colours).size).toBe(1);
  });

  it("leaves trailing sentence punctuation outside the link", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "Write to info@innospacetirana.com.",
    );
    expect(htmlOf()).toContain(">info@innospacetirana.com</a>.");
  });

  it("links a phone number as tel: in the brand colour, not the client's blue", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "Phone: +355 69 219 2666",
    );
    expect(htmlOf()).toContain(
      '<a href="tel:+355692192666" style="color:#25bdad">+355 69 219 2666</a>',
    );
  });

  // Same number as the phone line, but opened in WhatsApp, which wants bare digits.
  it("links the number on the WhatsApp line to WhatsApp, not the dialler", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "Phone: +355 69 219 2666\nWhatsApp: +355 69 219 2666",
    );
    const html = htmlOf();
    expect(html).toContain(
      'Phone: <a href="tel:+355692192666" style="color:#25bdad">+355 69 219 2666</a>',
    );
    expect(html).toContain(
      'WhatsApp: <a href="https://wa.me/355692192666" style="color:#25bdad">+355 69 219 2666</a>',
    );
  });

  it("closes every email with the WhatsApp line under the phone", async () => {
    vi.stubEnv("BUSINESS_PHONE", "+355 69 219 2666");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    const html = htmlOf();
    expect(html).toContain('href="https://wa.me/355692192666"');
    expect(html.indexOf("Phone:")).toBeLessThan(html.indexOf("WhatsApp:"));
    expect(html.indexOf("WhatsApp:")).toBeLessThan(html.indexOf("Email:"));
  });

  it("leaves years, prices and street numbers alone", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "15 EUR per day on 4 August 2026 at Nd 10, H 5, Apt 1",
    );
    expect(htmlOf()).not.toContain("tel:");
  });

  it("does not mistake the + separators in a maps URL for a phone number", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "https://maps.google.com/?q=Rr.+Pjeter+Bogdani+Tirana",
    );
    const html = htmlOf();
    expect(html).not.toContain("tel:");
    expect(html).toContain(
      'href="https://maps.google.com/?q=Rr.+Pjeter+Bogdani+Tirana"',
    );
  });

  it("treats a URL containing an @ as one URL, not a stray address", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "Open https://example.com/p?e=a@b.com now",
    );
    const html = htmlOf();
    expect(html).toContain('href="https://example.com/p?e=a@b.com"');
    expect(html).not.toContain("mailto:");
  });
});

describe("send outcome", () => {
  afterEach(() => send.mockResolvedValue({ data: null, error: null }));

  it("reports 'sent' when Resend accepts it", async () => {
    await expect(
      email.sendReservationEmail(RESERVATION, "confirmed"),
    ).resolves.toBe("sent");
  });

  // The SDK resolves refusals, so catching alone would save a silent booking.
  it("reports 'failed' when Resend refuses the address", async () => {
    send.mockResolvedValueOnce({
      data: null,
      error: { name: "validation_error", message: "Invalid `to` field" },
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      email.sendReservationEmail(RESERVATION, "confirmed"),
    ).resolves.toBe("failed");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("reports 'failed' when the call throws", async () => {
    send.mockRejectedValueOnce(new Error("ECONNRESET"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      email.sendReservationEmail(RESERVATION, "confirmed"),
    ).resolves.toBe("failed");
    err.mockRestore();
  });

  it("reports 'skipped', not 'failed', when there is no API key", async () => {
    vi.resetModules();
    vi.stubEnv("RESEND_API_KEY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fresh = await import("@/lib/email");
    await expect(
      fresh.sendReservationEmail(RESERVATION, "confirmed"),
    ).resolves.toBe("skipped");
    warn.mockRestore();
  });

  it("reports 'skipped' when the reservation carries no address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      email.sendReservationEmail(
        { ...RESERVATION, email: undefined },
        "confirmed",
      ),
    ).resolves.toBe("skipped");
    warn.mockRestore();
  });
});

describe("without an API key", () => {
  it("builds no client and reports the send as skipped", async () => {
    vi.resetModules();
    vi.stubEnv("RESEND_API_KEY", "");
    const fresh = await import("@/lib/email");
    await expect(
      fresh.sendReservationEmail(RESERVATION, "confirmed"),
    ).resolves.toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the cancel link on an email it cannot build one for", () => {
  it("is omitted when the reservation has already ended", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T12:00:00"));
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(htmlOf()).not.toContain("/cancel?token=");
    vi.useRealTimers();
  });

  it("is omitted when the reservation carries no end time", async () => {
    await email.sendReservationEmail(
      { ...RESERVATION, endsAt: undefined },
      "confirmed",
    );
    expect(htmlOf()).not.toContain("/cancel?token=");
  });
});

describe("the linkifier", () => {
  it("turns a phone number in the sign-off into a tel: link, digits only", async () => {
    vi.stubEnv("BUSINESS_PHONE", "+355 69 219 2666");
    const html = await reservationHtml();
    expect(html).toContain('href="tel:+355692192666"');
    expect(html).toContain(">+355 69 219 2666</a>");
  });

  it("reuses the client it already built rather than making a second one", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed");
    await email.sendReservationEmail(RESERVATION, "cancelled");
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("the preheader", () => {
  it("comes before the logo lockup, or the client scrapes the wordmark instead", async () => {
    const html = await reservationHtml();
    expect(html.indexOf("Confirmed:")).toBeGreaterThan(-1);
    expect(html.indexOf("Confirmed:")).toBeLessThan(html.indexOf(">inno<"));
  });

  it("names the booking and the organisation", async () => {
    const html = await reservationHtml();
    expect(html).toContain(
      "Confirmed: Booth 1 · Thursday, 16 July 2026 · 09:30 - 11:00 at Test Org.",
    );
  });

  it("is hidden every way a client might respect", async () => {
    const html = await reservationHtml();
    const div = /<div style="display:none;[^"]*">/.exec(html)?.[0] ?? "";
    for (const rule of [
      "display:none",
      "font-size:0",
      "line-height:0",
      "max-height:0",
      "max-width:0",
      "opacity:0",
      "overflow:hidden",
      "mso-hide:all",
    ]) {
      expect(div).toContain(rule);
    }
  });

  // Without the filler the client reads on into the logo and shows it.
  it("pads past the length a snippet reads", async () => {
    expect(await reservationHtml()).toContain("&#847;&#65279;".repeat(60));
  });

  // U+2007 is a real space: Gmail drew thirty of them as a visible hole.
  it("pads with zero-width characters only, leaving no visible gap", async () => {
    const hidden =
      /<div style="display:none;[^"]*">([\s\S]*?)<\/div>/.exec(
        await reservationHtml(),
      )?.[1] ?? "";
    expect(hidden).not.toContain("&#8199;");
    expect(hidden).not.toMatch(/\u2007|\u00a0/);
  });

  // The pad may count for nothing, so the copy has to fill the snippet alone.
  it("is long enough to fill a snippet unaided, on every status", async () => {
    for (const status of ["confirmed", "pending", "cancelled"] as const) {
      send.mockClear();
      await email.sendReservationEmail(RESERVATION, status);
      const hidden =
        /<div style="display:none;[^"]*">([\s\S]*?)<\/div>/.exec(
          htmlOf(),
        )?.[1] ?? "";
      const copy = hidden.replace(/(&#847;|&#65279;)+/g, "");
      expect(copy.length).toBeGreaterThan(140);
    }
  });

  it("describes a cancellation as cancelled, since its subject only says 'Update'", async () => {
    await email.sendReservationEmail(RESERVATION, "cancelled");
    expect(htmlOf()).toContain("Cancelled: Booth 1");
  });

  it("describes a pending request as awaiting approval", async () => {
    await email.sendReservationEmail(RESERVATION, "pending");
    expect(htmlOf()).toContain("Awaiting approval: Booth 1");
  });

  // An admin can rewrite the body, so the snippet cannot come from it.
  it("ignores a custom body and keeps describing the reservation", async () => {
    await email.sendReservationEmail(
      RESERVATION,
      "confirmed",
      "<script>x</script> hi",
    );
    expect(htmlOf()).toContain("Confirmed: Booth 1");
  });

  // The org is env copy, so an angle bracket would close the hidden div early.
  it("escapes the text it is given, so no markup can break out of the hidden div", async () => {
    vi.stubEnv("BUSINESS_NAME", "</div><b>Sale!</b>");
    const hidden =
      /<div style="display:none;[^"]*">([\s\S]*?)<\/div>/.exec(
        await reservationHtml(),
      )?.[1] ?? "";
    expect(hidden).toContain("&lt;/div&gt;&lt;b&gt;Sale!&lt;/b&gt;");
    expect(hidden).not.toContain("<b>");
  });
});

// Env copy reaches the HTML verbatim, so a real "&" must not become markup.
describe("escaping the env-supplied copy", () => {
  it("escapes the org in the footer and in the logo's alt text", async () => {
    vi.stubEnv("BUSINESS_NAME", 'Smith & Sons <"Tirana">');
    const html = await reservationHtml();
    expect(html).toContain('alt="Smith &amp; Sons &lt;&quot;Tirana&quot;&gt;"');
    expect(html).toContain(
      "<span>Smith &amp; Sons &lt;&quot;Tirana&quot;&gt;</span>",
    );
    expect(html).not.toContain("Smith & Sons");
  });

  // The calendar link still carries it, where a bare quote would end the href.
  it("never lets a quote in the website URL out into the markup", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
    vi.stubEnv(
      "BUSINESS_WEBSITE_URL",
      'https://x.test/?a=1&b=2"onclick="evil()',
    );
    const html = await reservationHtml();
    vi.useRealTimers();
    expect(html).toContain("Add to Google Calendar");
    expect(html).toContain("x.test");
    expect(html).not.toContain('"onclick="evil()');
  });

  // The button renders only while the slot is ahead, so pin "now" before it.
  it("escapes the cancel link, which carries the base URL from env", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
    vi.stubEnv("APP_BASE_URL", 'https://x.test/"onmouseover="evil()');
    const html = await reservationHtml();
    vi.useRealTimers();
    expect(html).toContain("Cancel this reservation");
    expect(html).toContain("&quot;onmouseover=&quot;evil()/cancel?token=");
    expect(html).not.toContain('"onmouseover="evil()');
  });

  it("escapes the logo src, built from that same base URL", async () => {
    vi.stubEnv("APP_BASE_URL", 'https://x.test/"onerror="evil()');
    const html = await reservationHtml();
    expect(html).toContain("&quot;onerror=&quot;evil()/logo-mark.svg");
    expect(html).not.toContain('"onerror="evil()');
  });

  it("leaves ordinary copy untouched", async () => {
    vi.stubEnv("BUSINESS_NAME", "Innospace Tirana");
    const html = await reservationHtml();
    expect(html).toContain('alt="Innospace Tirana"');
    expect(html).not.toContain("&amp;");
  });
});

// The inbox shows the app's name, never the bare sending address.
describe("the sender", () => {
  const sentFrom = () => send.mock.calls.at(-1)![0].from as string;

  it("puts the app's name in front of a bare EMAIL_FROM", async () => {
    vi.stubEnv("EMAIL_FROM", "scheduler@innospacetirana.com");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentFrom()).toBe(
      "Innospace Tirana Scheduler <scheduler@innospacetirana.com>",
    );
  });

  it("ignores spaces around the address", async () => {
    vi.stubEnv("EMAIL_FROM", "  scheduler@innospacetirana.com ");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentFrom()).toBe(
      "Innospace Tirana Scheduler <scheduler@innospacetirana.com>",
    );
  });

  it("leaves an EMAIL_FROM that already names itself as it is", async () => {
    vi.stubEnv("EMAIL_FROM", "Front Desk <desk@innospacetirana.com>");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentFrom()).toBe("Front Desk <desk@innospacetirana.com>");
  });
});

// A reply follows Reply-To, so the sender mailbox never has to be read.
describe("the reply address", () => {
  const sentReplyTo = (call: number = 0) =>
    send.mock.calls[call][0].replyTo as string | undefined;

  it("sends every status with EMAIL_REPLY_TO as the Reply-To, from EMAIL_FROM", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "info@example.test");
    for (const status of ["confirmed", "pending", "cancelled"] as const) {
      send.mockClear();
      await email.sendReservationEmail(RESERVATION, status);
      expect(sentReplyTo()).toBe("info@example.test");
      expect(send.mock.calls[0][0].from).toBe(
        "Innospace Tirana Scheduler <onboarding@resend.dev>",
      );
    }
  });

  // The display name is what tells a shared inbox which app a reply answers.
  it("passes a display name through untouched", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "Innospace Scheduler <info@example.test>");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentReplyTo()).toBe("Innospace Scheduler <info@example.test>");
  });

  it("sets no Reply-To while EMAIL_REPLY_TO is unset, so replies reach the sender", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentReplyTo()).toBeUndefined();
  });

  it("treats a blank EMAIL_REPLY_TO as unset", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "   ");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentReplyTo()).toBeUndefined();
  });

  it("reads the value at send time, so a change needs no restart of the client", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed");
    vi.stubEnv("EMAIL_REPLY_TO", "info@example.test");
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sentReplyTo(0)).toBeUndefined();
    expect(sentReplyTo(1)).toBe("info@example.test");
  });
});

describe("the accent rule under the header", () => {
  it("is a 2px band in the status colour", async () => {
    expect(await reservationHtml()).toContain(
      'style="height:2px;line-height:2px;font-size:0;background:#25bdad"',
    );
  });

  // An empty div still gets a line box, whose line-height thickens the rule.
  it("pins its line-height and font-size so no client can fatten it", async () => {
    const rule =
      /<div style="height:2px;[^"]*">.*?<\/div>/.exec(
        await reservationHtml(),
      )?.[0] ?? "";
    expect(rule).toContain("line-height:2px");
    expect(rule).toContain("font-size:0");
    // Outlook drops a truly empty box, so the rule carries an unseen space.
    expect(rule).toContain("&nbsp;");
  });

  it("takes the colour of the status, so a cancellation reads red", async () => {
    await email.sendReservationEmail(RESERVATION, "cancelled");
    expect(htmlOf()).toContain(
      "height:2px;line-height:2px;font-size:0;background:#b91c1c",
    );
  });

  it("reads amber on a pending request", async () => {
    await email.sendReservationEmail(RESERVATION, "pending");
    expect(htmlOf()).toContain(
      "height:2px;line-height:2px;font-size:0;background:#b45309",
    );
  });

  it("colours the heading to match the rule, on every status", async () => {
    for (const [status, colour, heading] of [
      ["confirmed", "#25bdad", "Reservation confirmed"],
      ["pending", "#b45309", "Reservation request received"],
      ["cancelled", "#b91c1c", "Reservation cancelled"],
    ] as const) {
      send.mockClear();
      await email.sendReservationEmail(RESERVATION, status);
      expect(htmlOf()).toContain(`background:${colour}">&nbsp;</div>`);
      expect(htmlOf()).toContain(
        `<h1 style="margin:0 0 16px;color:${colour};font-size:22px">${heading}</h1>`,
      );
    }
  });

  // Two stacked lines read as one furred edge, and at 2px the grey shows.
  it("is the only thing closing the header, which carries no border of its own", async () => {
    const html = await reservationHtml();
    expect(html).toContain('<div style="padding:22px 28px">');
    expect(html).not.toContain("padding:22px 28px;border-bottom");
  });
});

describe("the booking in the booker's calendar", () => {
  type Sent = {
    html: string;
    attachments?: { filename: string; content: Buffer; contentType: string }[];
  };
  const sent = () => send.mock.calls.at(-1)![0] as Sent;
  const ics = () =>
    sent().attachments![0].content.toString("utf8").replace(/\r\n /g, "");
  const field = (name: string) =>
    new RegExp(`^${name}:(.*)$`, "m").exec(ics().replace(/\r/g, ""))?.[1];
  const googleLink = () =>
    new URL(
      /href="(https:\/\/calendar\.google\.com\/[^"]+)"/
        .exec(sent().html)![1]
        .replace(/&amp;/g, "&"),
    );
  const week = (n: number): Reservation => ({
    ...RESERVATION,
    id: `rs_${n}`,
    seriesId: "series-1",
    startsAt: `2026-07-${16 + 7 * n}T09:30`,
    endsAt: `2026-07-${16 + 7 * n}T11:00`,
  });

  beforeEach(() => {
    send.mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
  });
  afterEach(() => vi.useRealTimers());

  // A plain file and a published event, so Gmail never shows its "Report spam" panel.
  it("attaches the booking as a plain calendar file, not an invitation", async () => {
    await email.sendReservationEmail(
      { ...RESERVATION, note: "Client call" },
      "confirmed",
    );
    const [file] = sent().attachments!;
    expect(file.filename).toBe("booth-reservation.ics");
    expect(file.contentType).toBe("application/ics");
    expect(field("METHOD")).toBe("PUBLISH");
    expect(ics()).not.toMatch(/ORGANIZER|ATTENDEE/);
    expect(field("UID")).toBe("rs_1@scheduler.example.test");
    expect(field("SUMMARY")).toBe("Booth 1 at Test Org");
    expect(field("STATUS")).toBe("CONFIRMED");
    expect(ics()).toContain("Note: Client call");
  });

  it("offers a Google Calendar button and points everyone else at the file", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sent().html).toContain("Add to Google Calendar");
    expect(sent().html).toContain(
      "For Apple Calendar, Outlook and others, open the attached booth-reservation.ics.",
    );
    expect(sent().html).not.toContain("calendar invitation");
    expect(sent().html).not.toContain("Gmail may ask");
    const link = googleLink();
    expect(link.searchParams.get("text")).toBe("Booth 1 at Test Org");
    expect(link.searchParams.get("dates")).toBe(
      "20260716T093000/20260716T110000",
    );
    expect(link.searchParams.get("ctz")).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
  });

  it("puts the calendar above the cancel link", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed");
    const html = sent().html;
    expect(html.indexOf("Add to Google Calendar")).toBeLessThan(
      html.indexOf("Cancel this reservation"),
    );
  });

  it("marks a pending request tentative, and the approval's file outranks it", async () => {
    await email.sendReservationEmail(RESERVATION, "pending");
    expect(field("STATUS")).toBe("TENTATIVE");
    expect(googleLink().searchParams.get("text")).toBe(
      "Booth 1 at Test Org (awaiting approval)",
    );
    const asked = Number(field("SEQUENCE"));
    await email.sendReservationEmail(
      { ...RESERVATION, updatedAt: "2026-07-02T09:00:00.000Z" },
      "confirmed",
    );
    expect(field("STATUS")).toBe("CONFIRMED");
    expect(field("UID")).toBe("rs_1@scheduler.example.test");
    expect(Number(field("SEQUENCE"))).toBeGreaterThan(asked);
  });

  // Calendar data on a cancel is what made Gmail show "Report spam" to people who never added it.
  it("carries no calendar data on a cancellation, only a reminder to delete it", async () => {
    await email.sendReservationEmail(
      { ...RESERVATION, status: "cancelled" },
      "cancelled",
      "Sorry, the booth is closed that day.",
    );
    expect(sent().attachments).toBeUndefined();
    expect(sent().html).not.toContain("calendar.google.com");
    expect(sent().html).toContain(
      "If you added this booking to your calendar, delete it there: this email can't remove it for you.",
    );
  });

  it("still attaches the file when the admin writes the body", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed", "Approved!");
    expect(sent().attachments).toHaveLength(1);
  });

  it("adds nothing about a calendar once the booking is over", async () => {
    vi.setSystemTime(new Date("2026-07-16T11:01:00"));
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sent().attachments).toBeUndefined();
    expect(sent().html).not.toContain("calendar");
    await email.sendReservationEmail(RESERVATION, "cancelled");
    expect(sent().html).not.toContain("calendar");
  });

  it("puts every date of a weekly series in the file and one repeat in the link", async () => {
    const series = [week(0), week(1), week(2)];
    await email.sendReservationEmail(series[0], "confirmed", undefined, series);
    expect(ics().match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(ics()).toContain("UID:rs_2@scheduler.example.test");
    expect(googleLink().searchParams.get("recur")).toBe(
      "RRULE:FREQ=WEEKLY;COUNT=3",
    );
    expect(sent().html).toContain("it holds all 3 dates.");
  });

  it("escapes the Google link in the HTML", async () => {
    await email.sendReservationEmail(RESERVATION, "confirmed");
    expect(sent().html).toMatch(/href="https:\/\/calendar[^"]*&amp;dates=/);
  });
});

describe("the email a booker gets after cancelling it themselves", () => {
  type Sent = {
    to: string[];
    subject: string;
    html: string;
    attachments?: { content: Buffer; contentType: string }[];
  };
  const sent = () => send.mock.calls.at(-1)![0] as Sent;
  const week = (n: number): Reservation => ({
    ...RESERVATION,
    id: `rs_${n}`,
    seriesId: "series-1",
    status: "cancelled",
    startsAt: `2026-07-${16 + 7 * n}T09:30`,
    endsAt: `2026-07-${16 + 7 * n}T11:00`,
  });

  beforeEach(() => {
    send.mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
  });
  afterEach(() => vi.useRealTimers());

  it("is a receipt with its own subject, and no apology", async () => {
    expect(
      await email.sendGuestCancellationEmail([
        { ...RESERVATION, status: "cancelled" },
      ]),
    ).toBe("sent");
    expect(sent().to).toEqual(["ada@example.com"]);
    expect(sent().subject).toBe(
      "Your Booth 1 reservation is cancelled for Thursday, 16 July 2026",
    );
    expect(sent().html).toContain(
      "As you asked, your reservation is cancelled:",
    );
    expect(sent().html).toContain("Reservation cancelled");
    expect(sent().html).not.toMatch(/sorry|apologi/i);
    // Nothing left to cancel, so no cancel button.
    expect(sent().html).not.toContain("/cancel?token=");
  });

  it("carries no calendar data, only a reminder to delete it", async () => {
    await email.sendGuestCancellationEmail([
      { ...RESERVATION, status: "cancelled" },
    ]);
    expect(sent().attachments).toBeUndefined();
    expect(sent().html).toContain(
      "If you added this booking to your calendar, delete it there",
    );
  });

  it("covers every date a series cancel released in one email", async () => {
    await email.sendGuestCancellationEmail([week(1), week(2)]);
    expect(send).toHaveBeenCalledOnce();
    expect(sent().subject).toBe(
      "Your Booth 1 weekly reservation is cancelled (2 dates)",
    );
    expect(sent().attachments).toBeUndefined();
    expect(sent().html).toContain("Thursday, 23 July 2026");
  });

  it("sends nothing when the cancel released nothing", async () => {
    expect(await email.sendGuestCancellationEmail([])).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });
});

// Gmail's phone app darkens white text in dark mode and shifts a plain ground's colour.
describe("a filled button in Gmail's dark mode", () => {
  // Before the slot, so the confirmation still carries both buttons.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-16T08:00:00"));
  });
  afterEach(() => vi.useRealTimers());

  // Rounded, the layers' soft corners did not cancel and Gmail's dark mode drew a white hairline there.
  it("keeps both layers square, the rounding on the link alone", async () => {
    const html = await reservationHtml();
    const layers = html.match(/<span class="gmail-blend-[a-z]+"[^>]*>/g) ?? [];
    expect(layers).toHaveLength(4);
    for (const layer of layers) expect(layer).not.toContain("border-radius");
    expect(html).toMatch(/<a [^>]*background-image[^>]*border-radius:8px/);
  });

  it("wraps its white label in the two blend layers, the padding on the inner one", async () => {
    const html = await reservationHtml();
    expect(html).toMatch(
      /color:#ffffff;[^>]*><span class="gmail-blend-screen" style="display:block"><span class="gmail-blend-difference" style="display:block;padding:11px 19px">[^<]+<\/span><\/span><\/a>/,
    );
  });

  // An inverted layer shows through wherever the inner one does not cover it.
  it("leaves the link itself no padding and no border, so the layers cover all of it", async () => {
    const html = await reservationHtml();
    const links = html.match(/<a [^>]*background-image[^>]*>/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).not.toContain("padding");
      expect(link).not.toContain("border:");
    }
  });

  it("repeats its colour as a gradient, the one ground Gmail leaves alone", async () => {
    expect(await reservationHtml()).toContain(
      "background:#25bdad;background-image:linear-gradient(#25bdad,#25bdad);color:#ffffff",
    );
  });

  // Elsewhere the layers' black grounds would show: only Gmail puts a <u> before the body.
  it("styles the layers for Gmail alone, in one block", async () => {
    const html = await reservationHtml();
    expect(html).toContain(
      "<style>u + .body .gmail-blend-screen{background:#000;mix-blend-mode:screen}u + .body .gmail-blend-difference{background:#000;mix-blend-mode:difference}</style>",
    );
    expect(html.match(/<style>/g)).toHaveLength(1);
    expect(html).toContain('<body class="body">');
  });

  // Gmail reads a style block from the head alone, and swaps the doctype for the <u> the rules look for.
  it("is a whole document with that block in its head", async () => {
    const html = await reservationHtml();
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
    const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
    expect(head).toContain("<style>");
    expect(html.indexOf("</head>")).toBeLessThan(html.indexOf("<body"));
    expect(html.slice(html.indexOf("<body"))).not.toContain("<style");
  });

  it("is so on every kind of email", async () => {
    await email.sendReservationEmail(RESERVATION, "cancelled");
    await email.sendGuestCancellationEmail([RESERVATION]);
    for (const call of [0, 1]) {
      expect(htmlOf(call).startsWith("<!DOCTYPE html>")).toBe(true);
      expect(htmlOf(call)).toContain("u + .body .gmail-blend-screen{");
    }
  });
});
