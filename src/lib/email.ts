import { Resend, type Attachment } from "resend";
import { COLORS } from "../../tailwind.config";
import { createCancelToken, createSeriesCancelToken } from "./auth";
import { boothName } from "./booths";
import { epochMsOf } from "./datetime";
import { getContactFromEnv, optionalEnv, requireEnv } from "./env-app";
import {
  googleCalendarUrl,
  icsCalendar,
  sequenceOf,
  type CalendarEvent,
  type CalendarStatus,
} from "./calendar";
import { APP_NAME, type ContactInfo, type Reservation } from "./types";
import {
  emailBodyText,
  emailHeading,
  emailPreheader,
  emailSubject,
  guestCancelledBody,
  guestCancelledSubject,
  WHATSAPP_LABEL,
  type EmailStatus,
  type Series,
} from "./templates";

const BRAND = COLORS.brand;
const INK = COLORS.emailText;

const ACCENT: Record<EmailStatus, string> = {
  confirmed: BRAND,
  pending: COLORS.statusPending,
  cancelled: COLORS.statusCancelled,
};

function baseUrl(): string {
  return requireEnv("APP_BASE_URL").replace(/\/$/, "");
}

// Bump when logo-mark.svg changes: Gmail's image proxy caches per URL.
const LOGO_VERSION = "6";

function emailLogoUrl(): string {
  return `${baseUrl()}/logo-mark.svg?v=${LOGO_VERSION}`;
}

// A PNG, not the website's inline SVG: most mail apps will not draw an SVG image.
const CREDIT_MARK_VERSION = "1";
const CREDIT_URL = "https://stackrover.tech";

function creditMarkUrl(): string {
  return `${baseUrl()}/stackrover-mark.png?v=${CREDIT_MARK_VERSION}`;
}

// The hub's "Created by" pill: floated right and small enough to share a phone's line with the name.
function creditPill(): string {
  return `<a href="${CREDIT_URL}" style="float:right;display:inline-block;margin-left:8px;padding:3px 10px 3px 5px;font-size:11px;line-height:18px;white-space:nowrap;border-radius:999px;background:#f2f2f2;border:1px solid #e0e0e0;color:${INK};text-decoration:none"><img src="${escapeHtml(creditMarkUrl())}" alt="" width="18" height="18" style="width:18px;height:18px;vertical-align:middle;border:0;margin-right:6px" />Created by <strong>stackrover.tech</strong></a>`;
}

// 329x308 artwork scaled to 32px tall; CSS-less clients need the attributes.
const MARK_HEIGHT = 32;
const MARK_WIDTH = 34;

const FONT_STACK =
  "'IBM Plex Sans',system-ui,Segoe UI,Arial,sans-serif" as const;

// Text wordmark, so dark mode can invert it; flat spans, as Gmail splits a table.
function logoLockup(org: string): string {
  return `<img src="${escapeHtml(emailLogoUrl())}" alt="${escapeHtml(org)}" width="${MARK_WIDTH}" height="${MARK_HEIGHT}" style="width:${MARK_WIDTH}px;height:${MARK_HEIGHT}px;vertical-align:middle;border:0" /><span style="display:inline-block;vertical-align:middle;padding-left:11px;font-family:${FONT_STACK}"><span style="display:block;font-size:23px;line-height:1;letter-spacing:-0.3px;color:${INK}"><span style="font-weight:700">inno</span><span style="font-weight:400">space</span></span><span style="display:block;font-size:9px;line-height:1;letter-spacing:2.1px;padding-top:4px;color:${BRAND}">TIRANA</span></span>`;
}

// Built on first send, so a keyless dev run never constructs one.
let _resend: Resend | null = null;
function client(): Resend | null {
  if (_resend) return _resend;
  const apiKey = optionalEnv("RESEND_API_KEY");
  if (!apiKey) {
    console.warn("[email] RESEND_API_KEY not set: skipping email.");
    return null;
  }
  _resend = new Resend(apiKey);
  return _resend;
}

/** EMAIL_FROM with the app's name in front, which the inbox shows as the sender, unless it carries its own. */
function from(): string {
  const address = requireEnv("EMAIL_FROM").trim();
  return address.includes("<") ? address : `${APP_NAME} <${address}>`;
}

// Where a reply lands instead of the sender; unset keeps the sender replyable.
function replyTo(): string | undefined {
  return optionalEnv("EMAIL_REPLY_TO");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// One pass, so a URL containing "@" is not half-eaten as an email.
const LINKABLE =
  /(https?:\/\/[^\s<]+)|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|(\+\d[\d\s().-]{7,}\d)/g;

// Text to safe HTML; linked here, or clients auto-link them in a clashing blue.
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const safe = escapeHtml(para)
        .replace(/\n/g, "<br/>")
        .replace(
          LINKABLE,
          (
            match: string,
            url: string | undefined,
            mail: string | undefined,
            phone: string | undefined,
            at: number,
            line: string,
          ) => {
            const link = (href: string, label: string) =>
              `<a href="${href}" style="color:${BRAND}">${label}</a>`;
            if (url) return link(url, url);
            if (mail) return link(`mailto:${mail}`, mail);
            // tel: wants digits only; the visible text keeps its spacing.
            // The same number, opened in WhatsApp rather than dialled.
            if (phone && line.slice(0, at).endsWith(`${WHATSAPP_LABEL} `))
              return link(`https://wa.me/${phone.replace(/\D/g, "")}`, phone);
            if (phone)
              return link(`tel:${phone.replace(/[^\d+]/g, "")}`, phone);
            return match;
          },
        );
      return `<p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.6">${safe}</p>`;
    })
    .join("");
}

// Zero-width only: Gmail draws a run of U+2007 spaces as a visible hole.
const PREHEADER_PAD = "&#847;&#65279;".repeat(60);

// Hidden every way a client might respect: only snippet readers should see it.
function preheaderHtml(text: string): string {
  return `<div style="display:none;font-size:0;line-height:0;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${escapeHtml(text)}${PREHEADER_PAD}</div>`;
}

// Only Gmail puts a <u> before the body, so no other app gets the black grounds these layers blend away.
// Gmail reads a style block from the head alone, which is why the email is a whole document.
const HEAD = `<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><style>u + .body .gmail-blend-screen{background:#000;mix-blend-mode:screen}u + .body .gmail-blend-difference{background:#000;mix-blend-mode:difference}</style></head>`;

function shell(opts: {
  accent: string;
  heading: string;
  bodyHtml: string;
  org: string;
  preheader: string;
}): string {
  const { accent, heading, bodyHtml, org, preheader } = opts;
  // No border: the accent rule below already closes the header.
  const header = `<div style="padding:22px 28px">
        ${logoLockup(org)}
      </div>`;
  // Type zeroed too: an empty div's line box would fatten the 2px rule.
  const accentRule = `<div style="height:2px;line-height:2px;font-size:0;background:${accent}">&nbsp;</div>`;
  return `<!DOCTYPE html>
<html lang="en">
${HEAD}
<body class="body">
  ${preheaderHtml(preheader)}
  <div style="background:${COLORS.accentBg};padding:28px 12px;font-family:${FONT_STACK}">
    <div style="max-width:560px;margin:0 auto;background:${COLORS.background};border-radius:14px;overflow:hidden;border:1px solid ${COLORS.border}">
      ${header}
      ${accentRule}
      <div style="padding:28px">
        <h1 style="margin:0 0 16px;color:${accent};font-size:22px">${heading}</h1>
        ${bodyHtml}
      </div>
      <div style="padding:14px 16px;background:${COLORS.footerBg};border-top:1px solid ${COLORS.divider};color:${COLORS.emailMuted};font-size:12px;line-height:26px;overflow:hidden">
        ${creditPill()}
        <span>${escapeHtml(org)}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

// Gmail's phone app darkens white text in dark mode and shifts a button's colour. The gradient is a
// ground Gmail leaves alone, and the two blend layers (styled in HEAD, for Gmail only) turn the label white again.
function filledButton(href: string, label: string, colour: string): string {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;background:${colour};background-image:linear-gradient(${colour},${colour});color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:13px"><span class="gmail-blend-screen" style="display:block;border-radius:8px"><span class="gmail-blend-difference" style="display:block;padding:11px 19px;border-radius:8px">${escapeHtml(label)}</span></span></a>`;
}

function cancelBlock(token: string, label: string, note: string): string {
  const link = `${baseUrl()}/cancel?token=${encodeURIComponent(token)}`;
  return `
    <div style="margin:26px 0 0;padding:18px 0 0;border-top:1px solid ${COLORS.divider}">
      ${filledButton(link, label, COLORS.statusCancelled)}
      <p style="margin:10px 0 0;color:${COLORS.emailMuted};font-size:12px">${note}</p>
    </div>`;
}

// The only proof of ownership: one reservation, expiring when that slot ends.
function cancelButton(r: Reservation): string {
  if (!r.id || !r.endsAt) return "";
  const expiresAt = epochMsOf(r.endsAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return "";

  return cancelBlock(
    createCancelToken(r.id, expiresAt),
    "Cancel this reservation",
    "Only you have this link, and it stops working once the reservation has passed.",
  );
}

// Names the series, so one link releases every date still ahead.
function seriesCancelButton(series: Series): string {
  const last = series[series.length - 1];
  const seriesId = last.seriesId;
  if (!seriesId || !last.endsAt) return "";
  const expiresAt = epochMsOf(last.endsAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return "";

  return cancelBlock(
    createSeriesCancelToken(seriesId, expiresAt),
    "Cancel all remaining dates",
    "Only you have this link. It cancels every date that has not started yet, and stops working after the last one.",
  );
}

const ICS_FILENAME = "booth-reservation.ics";

const CALENDAR_STATUS: Record<
  Exclude<EmailStatus, "cancelled">,
  CalendarStatus
> = {
  confirmed: "CONFIRMED",
  pending: "TENTATIVE",
};

function calendarEvent(
  r: Reservation,
  status: Exclude<EmailStatus, "cancelled">,
  contact: ContactInfo,
): CalendarEvent {
  const booth = boothName(r.boothId);
  const lines = [
    status === "pending"
      ? `Your ${booth} request at ${contact.org}, awaiting approval. The slot is held for you meanwhile.`
      : `Your ${booth} reservation at ${contact.org}.`,
    ...(r.note?.trim() ? [`Note: ${r.note.trim()}`] : []),
    `Questions: ${contact.phone}, ${contact.email}`,
    contact.url,
  ];
  return {
    // The app's host, so ids from another system can never collide with these.
    uid: `${r.id}@${new URL(baseUrl()).hostname}`,
    startsAt: r.startsAt ?? "",
    endsAt: r.endsAt ?? "",
    title: `${booth} at ${contact.org}${status === "pending" ? " (awaiting approval)" : ""}`,
    location: contact.org,
    description: lines.join("\n"),
    status: CALENDAR_STATUS[status],
    sequence: sequenceOf(r.updatedAt),
  };
}

const finePrint = (text: string): string =>
  `<p style="margin:18px 0 0;color:${COLORS.emailMuted};font-size:12px">${text}</p>`;

/** The add-to-calendar button and file, or on a cancel a reminder to delete it; nothing once it is over. */
function calendarParts(
  reservation: Reservation,
  status: EmailStatus,
  contact: ContactInfo,
  weekly: Series | undefined,
): { html: string; attachment?: Attachment } | null {
  const dates = weekly ?? [reservation];
  const last = dates[dates.length - 1];
  if (!last.endsAt || !(epochMsOf(last.endsAt) > Date.now())) return null;

  // No calendar data on a cancel: Gmail would offer "Report spam" to anyone who never added it.
  if (status === "cancelled") {
    return {
      html: finePrint(
        "If you added this booking to your calendar, delete it there: this email can't remove it for you.",
      ),
    };
  }

  const events = dates.map((r) => calendarEvent(r, status, contact));
  const ics = icsCalendar(events, new Date());
  if (!ics) return null;

  // The process zone is the space's (TZ is set on the server), as for every stored time.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const google = googleCalendarUrl(events[0], zone, dates.length);
  const other = weekly
    ? `For Apple Calendar, Outlook and others, open the attached ${ICS_FILENAME}: it holds all ${dates.length} dates.`
    : `For Apple Calendar, Outlook and others, open the attached ${ICS_FILENAME}.`;
  return {
    html: `
    <div style="margin:26px 0 0;padding:18px 0 0;border-top:1px solid ${COLORS.divider}">
      ${filledButton(google, "Add to Google Calendar", BRAND)}
      <p style="margin:10px 0 0;color:${COLORS.emailMuted};font-size:12px">${other}</p>
    </div>`,
    attachment: {
      filename: ICS_FILENAME,
      content: Buffer.from(ics, "utf8"),
      // A plain file, not text/calendar: that type is what makes Gmail treat it as an invitation.
      contentType: "application/ics",
    },
  };
}

/** "skipped" is nothing attempted; only "failed" means a refused send. */
export type EmailOutcome = "sent" | "skipped" | "failed";

export async function sendReservationEmail(
  reservation: Reservation,
  status: EmailStatus,
  customBody?: string,
  /** Every date of a weekly repeat: one email covers them all. */
  series?: Series,
): Promise<EmailOutcome> {
  return deliver(reservation, status, customBody, series);
}

/** The booker cancelled it themselves: a receipt for every date it released. */
export async function sendGuestCancellationEmail(
  /** Every date that cancel released, first to last. */
  cancelled: Series,
): Promise<EmailOutcome> {
  const first = cancelled[0];
  if (!first) return "skipped";
  const weekly = cancelled.length > 1 ? cancelled : undefined;
  const contact = getContactFromEnv();
  return deliver(
    first,
    "cancelled",
    guestCancelledBody(first, contact, boothName, weekly),
    weekly,
    guestCancelledSubject(first, boothName, weekly),
  );
}

async function deliver(
  reservation: Reservation,
  status: EmailStatus,
  customBody: string | undefined,
  series: Series | undefined,
  subject?: string,
): Promise<EmailOutcome> {
  const resend = client();
  if (!resend) return "skipped";
  if (!reservation.email) {
    console.warn("[email] reservation has no email: skipping.");
    return "skipped";
  }

  const contact = getContactFromEnv();
  const weekly = !!series && series.length > 1 ? series : undefined;
  const body = (
    customBody ?? emailBodyText(reservation, status, contact, boothName, weekly)
  ).trim();
  const cancel =
    status === "cancelled"
      ? ""
      : weekly
        ? seriesCancelButton(weekly)
        : cancelButton(reservation);
  const calendar = calendarParts(reservation, status, contact, weekly);

  // The SDK reports refusals in the resolved value, so inspect the result.
  let result: { error?: unknown } | undefined;
  try {
    result = await resend.emails.send({
      from: from(),
      to: [reservation.email],
      replyTo: replyTo(),
      subject:
        subject ??
        emailSubject(status, contact, boothName, reservation, weekly),
      html: shell({
        accent: ACCENT[status],
        heading: emailHeading(status),
        bodyHtml: textToHtml(body) + (calendar?.html ?? "") + cancel,
        org: contact.org,
        // Not the edited body: a custom one could open with anything.
        preheader: emailPreheader(
          reservation,
          status,
          contact,
          boothName,
          weekly,
        ),
      }),
      ...(calendar?.attachment ? { attachments: [calendar.attachment] } : {}),
    });
  } catch (err) {
    console.error("[email] send threw:", err);
    return "failed";
  }

  if (result?.error) {
    console.error("[email] Resend refused the send:", result.error);
    return "failed";
  }
  return "sent";
}
