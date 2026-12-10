// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DAYS,
  NOTE_DEMAND,
  fakeLayout,
  fakeServer,
  form,
  mountForm,
  reply,
} from "../helpers/dom";
import { CHECK_WAIT_MS } from "@/app/_booking/use-turnstile";
import { CHECK_PROMPT, checkFailedMessage } from "@/lib/bot-check";

// Cloudflare's script never loads here; a test refuses it through the handler the form gave.
const script = vi.hoisted(() => ({
  refuse: undefined as (() => void) | undefined,
}));
vi.mock("next/script", () => ({
  default: (p: { onError?: () => void }) => {
    script.refuse = p.onError;
    return null;
  },
}));
// Only what the screen hands it is of interest here; the menu has its own test.
vi.mock("@/components/Topbar", () => ({
  Topbar: (p: {
    brandHref?: string;
    brandLabel?: string;
    username?: string;
    email?: string;
    signOutTo?: string;
    myBookingsHref?: string;
  }) => (
    <>
      <a href={p.brandHref} aria-label={p.brandLabel} />
      <div data-testid="topbar">
        {[p.username, p.email, p.signOutTo].join("|")}
      </div>
      {p.myBookingsHref && <a href={p.myBookingsHref}>My bookings</a>}
    </>
  ),
}));
vi.mock("@/components/SiteFooter", () => ({ SiteFooter: () => null }));

const ADA = { name: "Ada Lovelace", email: "ada@example.com" };
const NAME_REASON = "Please enter your full name.";
const EMAIL_REASON = "Please enter your email.";

let server: ReturnType<typeof fakeServer>;
let rejections: unknown[];
const onRejection = (e: PromiseRejectionEvent) => rejections.push(e.reason);

beforeEach(() => {
  localStorage.clear();
  fakeLayout();
  server = fakeServer();
  rejections = [];
  window.addEventListener("unhandledrejection", onRejection);
});

afterEach(() => {
  window.removeEventListener("unhandledrejection", onRejection);
  cleanup();
  vi.unstubAllGlobals();
});

/** The form mounted with its first board in and the 09:00 pick seeded. */
async function ready() {
  const view = mountForm();
  await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
  await waitFor(() => expect(form.reserve().disabled).toBe(false));
  return view;
}

type User = Awaited<ReturnType<typeof ready>>["user"];

async function fillGuest(user: User, who = ADA) {
  await user.type(form.name(), who.name);
  await user.type(form.email(), who.email);
}

const pickHour = (from: string, to: string) =>
  fireEvent.click(form.hour(from, to));

/** One booking of this browser's on booth 1, day 1, 14:00 to 15:00. */
function ownBooking() {
  const at = `${DAYS[0]}T14:00`;
  localStorage.setItem(
    "innospace.mine",
    JSON.stringify([
      {
        k: `booth-1|${at}`,
        s: at,
        e: `${DAYS[0]}T15:00`,
        m: ADA.email,
        t: "tok-14",
      },
    ]),
  );
  server.taken = (booth) =>
    booth === "booth-1" && server.cancels.length === 0
      ? [{ start: "14:00", end: "15:00", label: "Booked" }]
      : [];
}

describe("first load", () => {
  it("opens on a free hour of the first booth and day, ready to reserve", async () => {
    await ready();
    expect(server.gets).toEqual([
      { booth: "booth-1", date: DAYS[0], fresh: false },
    ]);
    expect(form.booth(1).className).toContain("active");
    expect(form.reserve().disabled).toBe(false);
    expect(form.alerts()).toEqual([]);
  });

  it("names the logo link Innospace Tirana Scheduler, leading home", async () => {
    await ready();
    const brand = screen.getByRole("link", {
      name: "Innospace Tirana Scheduler",
    });
    expect(brand.getAttribute("href")).toBe("/");
  });

  // The reported case: cancelled on /bookings, then back on "/" within the edge's minute.
  it("skips the edge's copy when this browser changed a booking on another page a moment ago", async () => {
    localStorage.setItem("innospace.wroteAt", String(Date.now() - 5_000));
    await ready();
    expect(server.gets).toEqual([
      { booth: "booth-1", date: DAYS[0], fresh: true },
    ]);
  });

  it("takes the edge's copy again once that change is over a minute old", async () => {
    localStorage.setItem("innospace.wroteAt", String(Date.now() - 61_000));
    await ready();
    expect(server.gets).toEqual([
      { booth: "booth-1", date: DAYS[0], fresh: false },
    ]);
  });

  // Back from /bookings can restore this page as it was left, board included.
  it("asks for the board again when the browser restores the page from its history", async () => {
    await ready();
    localStorage.setItem("innospace.wroteAt", String(Date.now()));
    const restored = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(restored, "persisted", { value: true });
    window.dispatchEvent(restored);
    await waitFor(() => expect(server.gets).toHaveLength(2));
    expect(server.gets[1]).toEqual({
      booth: "booth-1",
      date: DAYS[0],
      fresh: true,
    });
    // A first visit fires pageshow too, and must not load the board twice.
    window.dispatchEvent(new Event("pageshow"));
    expect(server.gets).toHaveLength(2);
  });

  // Nothing merges classes at runtime, so two sizes on one field would both apply.
  it("gives each time field one height, width, padding and text size", async () => {
    await ready();
    const groups = [/^h-/, /^w-/, /^px-/, /^py-/, /^text-(xs|sm|base|lg)$/];
    for (const id of [
      "start-hours",
      "start-minutes",
      "end-hours",
      "end-minutes",
    ]) {
      const classes = [...document.getElementById(id)!.classList];
      for (const group of groups) {
        expect(classes.filter((c) => group.test(c))).toHaveLength(1);
      }
    }
  });

  it("marks both name and email as required", async () => {
    await ready();
    const labels = [...document.querySelectorAll(".guest-field > span")];
    expect(labels.map((l) => l.textContent)).toEqual([
      "Full name *",
      "Email *",
    ]);
    for (const star of document.querySelectorAll(".guest-field b")) {
      expect(star.getAttribute("aria-hidden")).toBe("true");
    }
    expect(form.name().required && form.email().required).toBe(true);
  });
});

describe("name and email", () => {
  it("turns every failing field red on a refused press, and sends nothing", async () => {
    const { user } = await ready();
    await user.click(form.reserve());
    expect(form.isRed(form.name())).toBe(true);
    expect(form.isRed(form.email())).toBe(true);
    expect(server.posts).toEqual([]);
  });

  it("shows no visible alert for them", async () => {
    const { user } = await ready();
    await user.click(form.reserve());
    expect(form.alerts()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("moves focus to the first failing field", async () => {
    const { user } = await ready();
    await user.click(form.reserve());
    expect(document.activeElement).toBe(form.name());
    await user.type(form.name(), ADA.name);
    await user.click(form.reserve());
    expect(document.activeElement).toBe(form.email());
  });

  // A reason rendered after the focus move is never read out.
  it("has the reason in the page by the time the field takes focus", async () => {
    const { user } = await ready();
    let heard = "";
    form.name().addEventListener("focus", () => {
      heard = form.reasonFor(form.name());
    });
    await user.click(form.reserve());
    expect(heard).toBe(NAME_REASON);
  });

  it("ties each red field to its own reason for a screen reader", async () => {
    const { user } = await ready();
    await user.click(form.reserve());
    expect(form.reasonFor(form.name())).toBe(NAME_REASON);
    expect(form.reasonFor(form.email())).toBe(EMAIL_REASON);
  });

  it("clears only the edited field's mark", async () => {
    const { user } = await ready();
    await user.click(form.reserve());
    await user.type(form.name(), "A");
    expect(form.isRed(form.name())).toBe(false);
    expect(form.reasonFor(form.name())).toBe("");
    expect(form.isRed(form.email())).toBe(true);
    expect(form.reasonFor(form.email())).toBe(EMAIL_REASON);
  });

  it("marks only the email when the name is fine", async () => {
    const { user } = await ready();
    await user.type(form.name(), ADA.name);
    await user.type(form.email(), "ada@example");
    await user.click(form.reserve());
    expect(form.isRed(form.name())).toBe(false);
    expect(form.isRed(form.email())).toBe(true);
    expect(form.reasonFor(form.email())).toBe(
      "Please enter a valid email address.",
    );
  });

  it("marks the field the server refuses, and moves focus there", async () => {
    for (const [refusal, field, other, reason] of [
      [reply.badEmail, form.email, form.name, "That domain takes no mail."],
      [reply.badName, form.name, form.email, "Please enter your name."],
    ] as const) {
      const { user } = await ready();
      await fillGuest(user);
      server.replies.push(refusal);
      await user.click(form.reserve());
      await waitFor(() => expect(form.isRed(field())).toBe(true));
      expect(form.reasonFor(field())).toBe(reason);
      expect(form.isRed(other())).toBe(false);
      expect(document.activeElement).toBe(field());
      expect(form.alerts()).toEqual([]);
      cleanup();
    }
  });

  it("clears a mark the server set once the next press goes through", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.badEmail);
    await user.click(form.reserve());
    await waitFor(() => expect(form.isRed(form.email())).toBe(true));
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).toContain("Reserved Booth 1"));
    expect(form.isRed(form.email())).toBe(false);
  });
});

describe("the note", () => {
  it("is optional for an ordinary booking", async () => {
    await ready();
    expect(form.noteRequired()).toBe(false);
    expect(form.note().getAttribute("aria-invalid")).toBe("false");
  });

  it("is asked for by the form itself at two hours, without a request", async () => {
    const { user } = await ready();
    await fillGuest(user);
    await user.click(document.getElementById("end-hours")!);
    await user.keyboard("{ArrowUp}");
    expect(form.pick()).toBe("09:00-11:00");
    expect(form.noteRequired()).toBe(true);
    expect(form.alerts()).toEqual([]);

    await user.click(form.reserve());
    expect(server.posts).toEqual([]);
    expect(form.alerts()).toHaveLength(1);
    expect(form.alerts()[0]).toContain("a note is required for 2 hours");
    expect(document.activeElement).toBe(form.note());
  });

  it("has its prompt in the page by the time the box takes focus", async () => {
    const { user } = await ready();
    await fillGuest(user);
    let heard = "";
    form.note().addEventListener("focus", () => {
      heard = form.reasonFor(form.note());
    });
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(heard).toBe(NOTE_DEMAND));
  });

  it("links its prompt to the box for a screen reader", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.alerts()).toEqual([NOTE_DEMAND]));
    expect(form.note().getAttribute("aria-invalid")).toBe("true");
    expect(form.reasonFor(form.note())).toBe(NOTE_DEMAND);

    await user.type(form.note(), "x");
    expect(form.note().getAttribute("aria-invalid")).toBe("false");
    expect(form.note().hasAttribute("aria-describedby")).toBe(false);
  });

  it("stays required through typing and clearing once the server asks", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));
    expect(form.note().className).toBe("note-box required");
    expect(document.activeElement).toBe(form.note());

    await user.type(form.note(), "x");
    expect(form.noteRequired()).toBe(true);
    expect(form.alerts()).toEqual([]);
    expect(form.note().className.trim()).toBe("note-box");

    await user.clear(form.note());
    expect(form.noteRequired()).toBe(true);
    expect(form.alerts()).toEqual([NOTE_DEMAND]);
  });

  it("does not send the refused attempt again while the note is empty", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));
    await user.click(form.reserve());
    await user.type(form.note(), "   ");
    await user.click(form.reserve());
    expect(server.posts).toHaveLength(1);

    await user.clear(form.note());
    await user.type(form.note(), "client call");
    await user.click(form.reserve());
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(server.posts[1].note).toBe("client call");
  });

  it("lapses when the pick changes and returns with it, for every pick asked about", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand, reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));

    pickHour("12:00", "13:00");
    expect(form.noteRequired()).toBe(false);
    expect(form.alerts()).toEqual([]);
    await user.click(form.reserve());
    await waitFor(() => expect(form.alerts()).toEqual([NOTE_DEMAND]));

    pickHour("09:00", "10:00");
    expect(form.noteRequired()).toBe(true);
    expect(form.alerts()).toEqual([NOTE_DEMAND]);
    pickHour("12:00", "13:00");
    expect(form.alerts()).toEqual([NOTE_DEMAND]);
    await user.click(form.reserve());
    expect(server.posts).toHaveLength(2);
  });

  it("lapses for another booker and returns for the first", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));

    await user.clear(form.email());
    await user.type(form.email(), "bob@example.com");
    expect(form.noteRequired()).toBe(false);
    await user.clear(form.email());
    await user.type(form.email(), "ADA@Example.com");
    expect(form.noteRequired()).toBe(true);
  });

  it("treats a fault in the note's text as an error, not a demand", async () => {
    const { user } = await ready();
    await fillGuest(user);
    await user.type(form.note(), "long");
    server.replies.push({
      status: 400,
      body: { ok: false, field: "note", error: "The note is too long." },
    });
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual(["The note is too long."]),
    );
    expect(form.noteRequired()).toBe(false);
    expect(document.activeElement).toBe(form.note());
  });
});

describe("a refused pick", () => {
  it("shows why and switches Reserve off for that pick alone", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.clash);
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual(["That overlaps an existing reservation."]),
    );
    expect(form.reserve().disabled).toBe(true);

    pickHour("12:00", "13:00");
    expect(form.alerts()).toEqual([]);
    expect(form.reserve().disabled).toBe(false);
    pickHour("09:00", "10:00");
    expect(form.reserve().disabled).toBe(true);
  });

  it("leaves Reserve usable after a refusal that is not about the pick", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.throttled);
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual([
        "Too many reservations. Try again later.",
      ]),
    );
    expect(form.reserve().disabled).toBe(false);
  });

  it("says so when the server cannot be reached", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.postFails = true;
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual([
        "Could not reach the server. Please try again.",
      ]),
    );
    expect(form.reserve().disabled).toBe(false);
    expect(form.reserve().textContent).toBe("Reserve");
    expect(rejections).toEqual([]);

    server.postFails = false;
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).toContain("Reserved Booth 1"));
  });
});

describe("a start that passes while Reserve is pressed", () => {
  const passed = {
    status: 400,
    body: { ok: false, error: "That time has already passed." },
  };

  // The refusal's reload moves "now" past the pick, so the pick follows it.
  it("moves the start to the board's new first minute, length kept, and says to press again", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(passed);
    server.earliest = "09:30";
    await user.click(form.reserve());
    await waitFor(() => expect(form.pick()).toBe("09:30-10:30"));
    expect(form.alerts()).toEqual([
      "That time has already passed. The start is now 09:30: press Reserve again.",
    ]);
    expect(form.reserve().disabled).toBe(false);

    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).toContain("Reserved Booth 1"));
    expect(server.posts.at(-1)).toMatchObject({ start: "09:30", end: "10:30" });
  });

  it("keeps the server's own reason when it refused for something else", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.clash);
    server.earliest = "09:30";
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual([
        "That overlaps an existing reservation. The start is now 09:30: press Reserve again.",
      ]),
    );
  });

  it("stays put and says it has passed, once, when the new first minute is taken", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(passed);
    server.earliest = "09:30";
    server.taken = () => [
      { start: "09:30", end: "11:00", label: "09:30 - 11:00" },
    ];
    await user.click(form.reserve());
    await waitFor(() => expect(server.gets.at(-1)?.fresh).toBe(true));
    await waitFor(() =>
      expect(form.alerts()).toEqual(["That time has already passed."]),
    );
    expect(form.pick()).toBe("09:00-10:00");
    expect(form.reserve().disabled).toBe(true);
  });
});

describe("the clock moving while the form is open", () => {
  const clock = (hhmmss: string) =>
    vi.setSystemTime(new Date(`${DAYS[0]}T${hhmmss}`));
  // What the minute timer does, and what a phone does on coming back from its lock screen.
  const tick = (hhmmss: string) => {
    clock(hhmmss);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    clock("12:02:30");
    server.earliest = "12:05";
  });
  afterEach(() => vi.useRealTimers());

  async function open() {
    const view = mountForm();
    await waitFor(() => expect(form.pick()).toBe("12:05-13:05"));
    return view;
  }

  it("moves a start the clock overtook to the next step, keeping the length chosen", async () => {
    const { user } = await open();
    await user.click(document.getElementById("end-minutes")!);
    await user.keyboard("35");
    expect(form.pick()).toBe("12:05-13:35");

    // Its own minute is still offered, as a page opened now would offer it.
    tick("12:05:40");
    expect(form.pick()).toBe("12:05-13:35");

    tick("12:06:00");
    expect(form.pick()).toBe("12:10-13:40");
    expect(form.alerts()).toEqual([]);
    expect(form.reserve().disabled).toBe(false);
  });

  // The digit was typed over a time that has since moved, so it no longer means anything.
  it("drops a half-typed digit when the clock moves the time under it", async () => {
    const { user } = await open();
    await user.click(document.getElementById("end-minutes")!);
    await user.keyboard("3");
    tick("12:06:00");
    expect(form.pick()).toBe("12:10-13:10");
    await user.click(form.note());
    expect(form.pick()).toBe("12:10-13:10");
    expect(form.alerts()).toEqual([]);
  });

  it("books the times on screen after the move", async () => {
    const { user } = await open();
    await fillGuest(user);
    tick("12:11:00");
    expect(form.pick()).toBe("12:15-13:15");
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).toContain("Reserved Booth 1"));
    expect(server.posts.at(-1)).toMatchObject({ start: "12:15", end: "13:15" });
  });

  it("leaves a start that is still ahead where the person put it", async () => {
    await open();
    pickHour("15:00", "16:00");
    tick("12:31:00");
    expect(form.pick()).toBe("15:00-16:00");
  });

  it("switches off the hours the clock has passed", async () => {
    await open();
    expect(form.hour("13:00", "14:00").disabled).toBe(false);
    tick("13:01:00");
    expect(form.hour("13:00", "14:00").disabled).toBe(true);
    expect(form.pick()).toBe("13:05-14:05");
  });

  it("stops the moved pick at the next booking", async () => {
    server.taken = () => [
      { start: "13:00", end: "14:00", label: "13:00 - 14:00" },
    ];
    const view = mountForm();
    await waitFor(() => expect(form.pick()).toBe("12:05-13:00"));
    tick("12:06:00");
    expect(form.pick()).toBe("12:10-13:00");
    view.unmount();
  });

  it("never moves another day's board", async () => {
    server.earliest = "00:00";
    await ready();
    tick("12:31:00");
    expect(form.pick()).toBe("09:00-10:00");
  });
});

describe("typing a new time", () => {
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  /** The times Reserve would book, which a half-typed field must not have touched. */
  const booking = () =>
    document.querySelector(".reserve-summary")?.textContent ?? "";

  it("raises nothing while the end hour is half typed, then takes both digits", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    await user.keyboard("1");
    expect(field("end-hours").value).toBe("1");
    expect(form.alerts()).toEqual([]);
    expect(booking()).toContain("09:00 - 10:00");
    expect(form.reserve().disabled).toBe(false);

    await user.keyboard("1");
    expect(form.pick()).toBe("09:00-11:00");
    expect(booking()).toContain("09:00 - 11:00");
    expect(document.activeElement).toBe(field("end-minutes"));
    expect(form.alerts()).toEqual([]);
  });

  it("raises nothing while the minutes are half typed", async () => {
    const { user } = await ready();
    await user.click(field("end-minutes"));
    await user.keyboard("3");
    expect(form.alerts()).toEqual([]);
    expect(booking()).toContain("09:00 - 10:00");
    await user.keyboard("0");
    expect(booking()).toContain("09:00 - 10:30");
    expect(form.alerts()).toEqual([]);
  });

  // No second digit could follow a 7 in the minutes, so it is a whole entry at once.
  it("takes a digit that can only stand alone, and judges it once the time fields are left", async () => {
    const { user } = await ready();
    await user.click(field("end-minutes"));
    await user.keyboard("7");
    // Taken as 10:07 without waiting for a second digit, which Reserve already refuses.
    expect(form.reserve().disabled).toBe(true);
    expect(form.alerts()).toEqual([]);
    await user.click(form.note());
    expect(form.alerts()).toEqual(["Please choose times in 5-minute steps."]);
  });

  // 09:00 to 09:45 is typed hour first, so for a moment the end is not after the start.
  it("stays quiet between the hour and the minutes of one time", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    for (const key of ["0", "9", "4", "5"]) {
      await user.keyboard(key);
      expect(form.alerts()).toEqual([]);
    }
    expect(form.pick()).toBe("09:00-09:45");
    await user.click(form.note());
    expect(form.alerts()).toEqual([]);
    expect(form.reserve().disabled).toBe(false);
  });

  it("says what is wrong at once when the caret leaves the time fields", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    await user.keyboard("08");
    expect(document.activeElement).toBe(field("end-minutes"));
    expect(form.alerts()).toEqual([]);
    await user.click(form.note());
    expect(form.alerts()).toEqual([
      "The end time must be after the start time.",
    ]);
    // Back in a field it still stands, until a keystroke starts the fix.
    await user.click(field("end-hours"));
    expect(form.alerts()).toHaveLength(1);
    await user.keyboard("1");
    expect(form.alerts()).toEqual([]);
  });

  // Reserve is off for a wrong time, so the reason must come without leaving the field.
  it("says what is wrong once the typing stops, the caret still in its field", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    await user.keyboard("08");
    // Still typing: the bar keeps the times as typed, and nothing is said yet.
    expect(form.alerts()).toEqual([]);
    expect(booking()).toContain("09:00 - 08:00");
    expect(form.reserve().disabled).toBe(true);

    await waitFor(
      () =>
        expect(form.alerts()).toEqual([
          "The end time must be after the start time.",
        ]),
      { timeout: 4000 },
    );
    expect(document.activeElement).toBe(field("end-minutes"));
    expect(booking()).toBe("Pick a start and end time to reserve.");
  });

  // A new board replaces the fields mid-edit, and the form must not stay silent after it.
  it("speaks again after the fields were replaced with the caret still inside", async () => {
    const { user } = await ready();
    await fillGuest(user);
    await user.click(field("end-minutes"));
    await user.keyboard("{ArrowUp}");
    fireEvent.click(form.day(2));
    await waitFor(() => expect(server.gets.at(-1)?.date).toBe(DAYS[1]));
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    // The fields show the new pick a render before the form holds it, and Reserve is off until then.
    await waitFor(() => expect(form.reserve().disabled).toBe(false));

    server.replies.push({
      status: 400,
      body: { ok: false, error: "That time has already passed." },
    });
    server.earliest = "09:30";
    server.taken = () => [
      { start: "09:30", end: "11:00", label: "09:30 - 11:00" },
    ];
    fireEvent.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual(["That time has already passed."]),
    );
  });

  it("settles a lone digit when the field is left", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    await user.keyboard("1");
    await user.click(form.note());
    expect(form.pick()).toBe("09:00-01:00");
    expect(form.alerts()).toEqual([
      "The end time must be after the start time.",
    ]);
  });

  it("changes nothing when a field is emptied and left", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    await user.keyboard("{Backspace}{Backspace}");
    expect(field("end-hours").value).toBe("");
    expect(form.alerts()).toEqual([]);
    await user.click(form.note());
    expect(form.pick()).toBe("09:00-10:00");
    expect(form.alerts()).toEqual([]);
  });

  it("forgets a lone digit once an arrow key steps the value instead", async () => {
    const { user } = await ready();
    await user.click(field("end-hours"));
    await user.keyboard("1{ArrowUp}");
    expect(form.pick()).toBe("09:00-11:00");
    await user.click(form.note());
    expect(form.pick()).toBe("09:00-11:00");
  });
});

describe("a booking that goes through", () => {
  it("sends the slot and the booker, confirms, and starts over", async () => {
    const { user } = await ready();
    await fillGuest(user, {
      name: "  Ada   Lovelace ",
      email: "Ada@Example.com",
    });
    await user.type(form.note(), "client call");
    server.taken = () =>
      server.posts.length
        ? [{ start: "09:00", end: "10:00", label: "Booked" }]
        : [];
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));

    expect(server.posts).toEqual([
      {
        boothId: "booth-1",
        date: DAYS[0],
        start: "09:00",
        end: "10:00",
        note: "client call",
        turnstileToken: "",
        fullName: "Ada Lovelace",
        email: "ada@example.com",
      },
    ]);
    expect(form.banner()).toBe(
      "Reserved Booth 1 on Thursday, 16 July 2026, 09:00 - 10:00. We've emailed ada@example.com a confirmation, with a link to cancel if your plans change.",
    );
    expect(form.note().value).toBe("");
    await waitFor(() => expect(form.pick()).toBe("10:00-11:00"));
    expect(server.gets.at(-1)).toMatchObject({ booth: "booth-1", fresh: true });
    expect(document.querySelector(".daycal-block.mine")?.textContent).toContain(
      "You",
    );
  });

  it("keeps Reserve off until the board is back, so the slot cannot be sent twice", async () => {
    const { user } = await ready();
    await fillGuest(user);
    const post = server.holdPost();
    await user.click(form.reserve());
    const board = server.holdBoard();
    post.open();
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(form.reserve().disabled).toBe(true);
    board.open();
    await waitFor(() => expect(form.reserve().disabled).toBe(false));
  });

  it("words a booking that waits for approval differently", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push((b) => reply.booked(b, "pending"));
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.banner()).toContain("Request submitted: Booth 1"),
    );
  });

  it("forgets earlier refusals", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));
    pickHour("12:00", "13:00");
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    expect(form.noteRequired()).toBe(false);
  });
});

describe("switching booth or day", () => {
  it("clears the red fields, the note prompt and any banner", async () => {
    const { user } = await ready();
    await user.click(form.reserve());
    expect(form.isRed(form.name())).toBe(true);
    await user.click(form.booth(2));
    expect(form.isRed(form.name())).toBe(false);
    expect(form.isRed(form.email())).toBe(false);
    expect(form.reasonFor(form.name())).toBe("");
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));

    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.alerts()).toEqual([NOTE_DEMAND]));
    await user.click(form.day(2));
    expect(form.alerts()).toEqual([]);
    expect(form.noteRequired()).toBe(false);
  });

  it("keeps what was typed", async () => {
    const { user } = await ready();
    await fillGuest(user);
    await user.type(form.note(), "my note");
    await user.click(form.booth(3));
    await user.click(form.day(3));
    expect(form.name().value).toBe(ADA.name);
    expect(form.email().value).toBe(ADA.email);
    expect(form.note().value).toBe("my note");
  });

  it("drops the pick at once, so Reserve waits for the new board", async () => {
    const { user } = await ready();
    pickHour("14:00", "15:00");
    const board = server.holdBoard();
    await user.click(form.booth(2));
    expect(form.timeCard()).toContain("Loading availability");
    expect(form.reserve().disabled).toBe(true);

    server.taken = () => [{ start: "09:00", end: "10:00", label: "Booked" }];
    board.open();
    await waitFor(() => expect(form.pick()).toBe("10:00-11:00"));
    await waitFor(() => expect(form.reserve().disabled).toBe(false));
    expect(server.gets.at(-1)).toMatchObject({ booth: "booth-2" });
  });

  it("forgets a note the server asked for on the board left behind", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));
    await user.click(form.booth(2));
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    await user.click(form.booth(1));
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    expect(form.noteRequired()).toBe(false);
    expect(form.alerts()).toEqual([]);
  });
});

describe("a reply that lands after the form moved on", () => {
  const FAILED =
    "Booth 1 on Thursday, 16 July 2026, 09:00 - 10:00 was not reserved.";

  it("names the booking that failed and marks nothing on the new board", async () => {
    for (const refusal of [reply.clash, reply.noteDemand, reply.badEmail]) {
      const { user } = await ready();
      await fillGuest(user);
      const post = server.holdPost();
      server.replies.push(refusal);
      await user.click(form.reserve());
      await user.click(form.booth(2));
      post.open();
      await waitFor(() => expect(form.alerts()).toHaveLength(1));
      expect(form.alerts()[0]).toBe(`${FAILED} ${refusal.body.error}`);
      expect(form.isRed(form.email())).toBe(false);
      expect(form.noteRequired()).toBe(false);
      expect(document.activeElement).not.toBe(form.note());
      expect(document.activeElement).not.toBe(form.email());
      await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
      expect(server.gets.at(-1)).toMatchObject({ booth: "booth-2" });
      cleanup();
    }
  });

  it("does the same when only the pick changed, and still remembers the verdict", async () => {
    const { user } = await ready();
    await fillGuest(user);
    const post = server.holdPost();
    server.replies.push(reply.clash);
    await user.click(form.reserve());
    pickHour("12:00", "13:00");
    post.open();
    await waitFor(() =>
      expect(form.alerts()).toEqual([
        `${FAILED} That overlaps an existing reservation.`,
      ]),
    );
    expect(form.reserve().disabled).toBe(false);
    pickHour("09:00", "10:00");
    expect(form.reserve().disabled).toBe(true);
  });

  it("does not mark an email corrected while the request was out", async () => {
    const { user } = await ready();
    await fillGuest(user, { name: ADA.name, email: "ada@exmaple.cm" });
    const post = server.holdPost();
    server.replies.push(reply.badEmail);
    await user.click(form.reserve());
    await user.clear(form.email());
    await user.type(form.email(), ADA.email);
    post.open();
    await waitFor(() => expect(form.alerts()).toHaveLength(1));
    expect(form.isRed(form.email())).toBe(false);
  });
});

describe("focus when a refusal arrives", () => {
  it("goes to the field it names while the user is idle", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(document.activeElement).toBe(form.note()));
  });

  it("is not pulled out of a field the user has moved into", async () => {
    const { user } = await ready();
    await fillGuest(user);
    const post = server.holdPost();
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await user.click(form.name());
    post.open();
    await waitFor(() => expect(form.alerts()).toEqual([NOTE_DEMAND]));
    expect(document.activeElement).toBe(form.name());
    await user.keyboard(" King");
    expect(form.name().value).toBe("Ada Lovelace King");
    expect(form.note().value).toBe("");
  });
});

describe("the board itself", () => {
  it("says so and offers a retry when it cannot be loaded", async () => {
    for (const failure of ["drop", "html"] as const) {
      server.boardFails = failure;
      const { user } = mountForm();
      await waitFor(() =>
        expect(form.timeCard()).toContain("Couldn't load availability."),
      );
      expect(form.reserve().disabled).toBe(true);
      expect(rejections).toEqual([]);

      server.boardFails = null;
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
      await waitFor(() => expect(form.reserve().disabled).toBe(false));
      cleanup();
    }
  });

  it("does not leave the old board up when a refresh fails", async () => {
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.throttled);
    server.boardFails = "drop";
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.timeCard()).toContain("Couldn't load availability."),
    );
    expect(form.reserve().disabled).toBe(true);
    expect(rejections).toEqual([]);
  });

  it("refreshes in place after a refusal, keeping the pick and the fields", async () => {
    const { user } = await ready();
    await fillGuest(user);
    pickHour("14:00", "15:00");
    const startField = document.getElementById("start-hours");
    server.replies.push(reply.throttled);
    await user.click(form.reserve());
    await waitFor(() => expect(form.alerts()).toHaveLength(1));

    const board = server.holdBoard();
    server.replies.push(reply.throttled);
    await user.click(form.reserve());
    await waitFor(() => expect(server.gets).toHaveLength(3));
    expect(form.timeCard()).not.toContain("Loading availability");
    expect(document.getElementById("start-hours")).toBe(startField);
    board.open();
    await waitFor(() => expect(server.gets.at(-1)?.fresh).toBe(true));
    expect(form.pick()).toBe("14:00-15:00");
    expect(document.getElementById("start-hours")).toBe(startField);
  });

  it("keeps an open cancel dialog through that refresh", async () => {
    ownBooking();
    const { user } = await ready();
    await fillGuest(user);
    const post = server.holdPost();
    server.replies.push(reply.clash);
    await user.click(form.reserve());
    fireEvent.click(document.querySelector(".daycal-block.can-cancel")!);
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this reservation",
    });
    post.open();
    await waitFor(() => expect(server.gets).toHaveLength(2));
    await waitFor(() => expect(form.alerts()).toHaveLength(1));
    expect(
      screen.getByRole("dialog", { name: "Cancel this reservation" }),
    ).toBe(dialog);
  });
});

// Google sign-in is optional: a guest books as before, a member types nothing.
describe("signed in with Google", () => {
  const member = { name: "Ada Lovelace", email: "ada@example.com" };
  const labels = () =>
    [...document.querySelectorAll(".field-label")].map((l) => l.textContent);
  const repeat = () =>
    document.getElementById("repeatWeeks") as HTMLInputElement | null;
  const repeatOptions = () =>
    screen.queryAllByRole("option").map((o) => o.textContent);

  /** Opens the dropdown and clicks the row, the way a person picks. */
  async function chooseRepeat(user: User, label: string) {
    await user.click(repeat()!);
    await user.click(screen.getByRole("option", { name: label }));
  }

  async function readyAsMember(props = {}) {
    server.member = member;
    const view = mountForm({ maxRepeatWeeks: 8, ...props });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    await waitFor(() => expect(form.reserve().disabled).toBe(false));
    return view;
  }

  it("drops the details card and names the booker in the top bar instead", async () => {
    await readyAsMember();
    expect(form.name()).toBeNull();
    expect(form.email()).toBeNull();
    expect(labels()).not.toContain("Your details");
    expect(labels()).toContain("Repeat");
    expect(document.body.textContent).not.toContain("Sign in with Google");
    // The menu on the right carries the name, the address and the way out.
    expect(screen.getByTestId("topbar").textContent).toBe(
      "Ada Lovelace|ada@example.com|/",
    );
    expect(
      screen.queryByRole("link", { name: "Sign in with Google" }),
    ).toBeNull();
  });

  it("books with no name or email in the body: the session carries them", async () => {
    const { user } = await readyAsMember();
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(server.posts).toEqual([
      {
        boothId: "booth-1",
        date: DAYS[0],
        start: "09:00",
        end: "10:00",
        note: "",
        turnstileToken: "",
      },
    ]);
    expect(form.banner()).toContain("We've emailed ada@example.com");
  });

  it("offers a weekly repeat, says so in the summary, and sends the count", async () => {
    const { user } = await readyAsMember();
    expect(repeat()?.value).toBe("Just this once");
    expect(repeatOptions()).toEqual([]);
    await user.click(repeat()!);
    expect(repeatOptions()).toEqual([
      "Just this once",
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => `Every week for ${n} weeks`),
    ]);
    await user.click(
      screen.getByRole("option", { name: "Every week for 3 weeks" }),
    );
    expect(repeat()?.value).toBe("Every week for 3 weeks");
    expect(repeatOptions()).toEqual([]);
    expect(document.querySelector(".reserve-summary")?.textContent).toContain(
      "every week for 3 weeks",
    );

    server.otherwise = (b) => ({
      status: 201,
      body: {
        ok: true,
        reservation: {
          id: "r1",
          status: "confirmed",
          boothId: b.boothId,
          startsAt: `${b.date}T${b.start}`,
          endsAt: `${b.date}T${b.end}`,
        },
        reservations: [
          {
            id: "r1",
            startsAt: `${DAYS[0]}T09:00`,
            endsAt: `${DAYS[0]}T10:00`,
            cancelToken: "tok-1",
          },
          {
            id: "r2",
            startsAt: `2026-07-23T09:00`,
            endsAt: `2026-07-23T10:00`,
            cancelToken: "tok-2",
          },
          {
            id: "r3",
            startsAt: `2026-07-30T09:00`,
            endsAt: `2026-07-30T10:00`,
            cancelToken: "tok-3",
          },
        ],
      },
    });
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(server.posts[0]).toMatchObject({ repeatWeeks: 3 });
    expect(form.banner()).toBe(
      "Reserved Booth 1 on Thursday, 16 July 2026, 09:00 - 10:00, every week for 3 weeks. We've emailed ada@example.com a confirmation, with a link to cancel if your plans change.",
    );
    // Every date is remembered as this browser's, with its own cancel token.
    const mine = JSON.parse(localStorage.getItem("innospace.mine") ?? "[]");
    expect(mine.map((m: { k: string; t: string }) => [m.k, m.t])).toEqual([
      ["booth-1|2026-07-30T09:00", "tok-3"],
      ["booth-1|2026-07-23T09:00", "tok-2"],
      [`booth-1|${DAYS[0]}T09:00`, "tok-1"],
    ]);
    // Back to a single booking, so the next press cannot repeat by accident.
    expect(repeat()?.value).toBe("Just this once");
  });

  it("sends no count for a single booking", async () => {
    const { user } = await readyAsMember();
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(server.posts[0]).not.toHaveProperty("repeatWeeks");
  });

  it("lets a refusal of a repeat expire when the count changes", async () => {
    const { user } = await readyAsMember();
    await chooseRepeat(user, "Every week for 2 weeks");
    server.replies.push({
      status: 409,
      body: {
        ok: false,
        error: "Thursday, 23 July 2026: That time slot is no longer available.",
      },
    });
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual([
        "Thursday, 23 July 2026: That time slot is no longer available.",
      ]),
    );
    expect(form.reserve().disabled).toBe(true);
    await chooseRepeat(user, "Just this once");
    expect(form.alerts()).toEqual([]);
    expect(form.reserve().disabled).toBe(false);
  });

  it("picks a repeat from the keyboard: arrows to open and move, Enter to take", async () => {
    const { user } = await readyAsMember();
    await user.click(repeat()!);
    await user.keyboard("{Escape}");
    expect(repeatOptions()).toEqual([]);
    await user.keyboard("{ArrowDown}");
    expect(repeat()?.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(repeat()?.value).toBe("Every week for 3 weeks");
    expect(repeatOptions()).toEqual([]);
    expect(document.querySelector(".reserve-summary")?.textContent).toContain(
      "every week for 3 weeks",
    );
  });

  it("narrows the list to what is typed, and leaves the count on Escape", async () => {
    const { user } = await readyAsMember();
    await user.click(repeat()!);
    await user.keyboard("5");
    expect(repeatOptions()).toEqual(["Every week for 5 weeks"]);
    await user.keyboard("x");
    expect(repeatOptions()).toEqual([]);
    expect(screen.getByRole("listbox").textContent).toBe(
      "Nothing matches that.",
    );
    await user.keyboard("{Escape}");
    expect(repeat()?.value).toBe("Just this once");
  });

  it("closes the list on a click elsewhere, keeping the count", async () => {
    const { user } = await readyAsMember();
    await chooseRepeat(user, "Every week for 2 weeks");
    await user.click(repeat()!);
    expect(repeatOptions()).toHaveLength(8);
    await user.click(document.body);
    expect(repeatOptions()).toEqual([]);
    expect(repeat()?.value).toBe("Every week for 2 weeks");
  });

  it("links a member to their bookings page", async () => {
    await readyAsMember();
    expect(
      screen.getByRole("link", { name: "My bookings" }).getAttribute("href"),
    ).toBe("/bookings");
  });

  it("offers a guest no my bookings", async () => {
    await ready();
    expect(screen.queryByRole("link", { name: "My bookings" })).toBeNull();
  });

  it("gives a guest no menu in the top bar", async () => {
    await ready();
    expect(screen.getByTestId("topbar").textContent).toBe("||/");
  });

  // Google vouched for them, so the Cloudflare widget never loads.
  it("skips the bot check: no widget, and Reserve is not held up for a token", async () => {
    const { user } = await readyAsMember({ turnstileSiteKey: "site-key" });
    expect(document.querySelector(".turnstile-slot")).toBeNull();
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(form.alerts()).toEqual([]);
    expect(server.posts).toHaveLength(1);
  });

  // The page is cached at the edge for everyone, so only this call may say who.
  it("learns who is signed in from /api/me, asked once and never cached", async () => {
    await readyAsMember();
    expect(server.whoAsked).toBe(1);
    const call = vi
      .mocked(fetch)
      .mock.calls.find(([u]) => String(u) === "/api/me");
    expect(call?.[1]).toMatchObject({ cache: "no-store" });
  });

  it("books as a guest when /api/me cannot be reached", async () => {
    server.member = member;
    server.meFails = true;
    mountForm({ maxRepeatWeeks: 8 });
    await waitFor(() => expect(form.name()).not.toBeNull());
    expect(screen.getByTestId("topbar").textContent).toBe("||/");
    expect(repeat()).toBeNull();
  });

  it("shows no card at all when only one week is allowed", async () => {
    await readyAsMember({ maxRepeatWeeks: 1 });
    expect(repeat()).toBeNull();
    expect(labels()).not.toContain("Repeat");
    expect(document.querySelector(".guest-card")).toBeNull();
  });
});

describe("a guest offered Google sign-in", () => {
  it("sees the link only when sign-in is configured, beside the usual fields", async () => {
    mountForm({ googleSignIn: true });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    const link = screen.getByRole("link", { name: "Sign in with Google" });
    expect(link.getAttribute("href")).toBe("/api/auth/google");
    // Google's mark sits in the button, decorative, so the name stays the words.
    const mark = link.querySelector("svg.google-mark");
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
    expect(mark?.querySelectorAll("path")).toHaveLength(4);
    expect(link.textContent?.trim()).toBe("Sign in with Google");
    expect(form.name()).toBeTruthy();
    expect(form.email()).toBeTruthy();
    expect(document.getElementById("repeatWeeks")).toBeNull();
  });

  it("still faces the bot check as a guest, which Reserve waits for", async () => {
    mountForm({ turnstileSiteKey: "site-key" });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    const user = (await import("@testing-library/user-event")).default.setup();
    await fillGuest(user);
    expect(document.querySelector(".turnstile-slot")).not.toBeNull();
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    expect(form.alerts()).toEqual([]);
    expect(server.posts).toEqual([]);
  });

  it("sees no link while sign-in is off", async () => {
    await ready();
    expect(
      screen.queryByRole("link", { name: "Sign in with Google" }),
    ).toBeNull();
  });

  it("is told when Google sent them back without a session, and can still book", async () => {
    mountForm({ googleSignIn: true, signInFailed: true });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    expect(form.alerts()).toEqual([
      "Google sign-in didn't complete. You can still book as a guest below.",
    ]);
    const user = (await import("@testing-library/user-event")).default.setup();
    await fillGuest(user);
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(form.alerts()).toEqual([]);
    expect(server.posts).toHaveLength(1);
  });
});

describe("cancelling from the board", () => {
  it("frees the slot, says so, and forgets what the server had asked", async () => {
    ownBooking();
    const { user } = await ready();
    await fillGuest(user);
    server.replies.push(reply.noteDemand);
    await user.click(form.reserve());
    await waitFor(() => expect(form.noteRequired()).toBe(true));

    fireEvent.click(document.querySelector(".daycal-block.can-cancel")!);
    await user.click(screen.getByRole("button", { name: "Yes, cancel it" }));
    await waitFor(() =>
      expect(form.banner()).toContain("Your reservation is cancelled."),
    );
    expect(server.cancels).toEqual([{ token: "tok-14" }]);
    expect(form.noteRequired()).toBe(false);
    expect(form.alerts()).toEqual([]);
    await waitFor(() =>
      expect(document.querySelector(".daycal-block")).toBeNull(),
    );
    expect(form.pick()).toBe("09:00-10:00");
  });
});

type TurnstileOptions = Parameters<
  NonNullable<Window["turnstile"]>["render"]
>[1];

/** Cloudflare's script stood in for: the options it was handed, and what was asked of it. */
function fakeTurnstile() {
  const widget = {
    options: null as TurnstileOptions | null,
    slot: null as HTMLElement | null,
    resets: [] as (string | undefined)[],
    removed: [] as (string | undefined)[],
    /** Fires one of the widget's callbacks the way Cloudflare would. */
    fire(name: keyof TurnstileOptions, token?: string) {
      const cb = widget.options?.[name] as ((t?: string) => void) | undefined;
      act(() => cb?.(token));
    },
  };
  window.turnstile = {
    render: (slot, options) => {
      widget.slot = slot;
      widget.options = options;
      return "w-1";
    },
    reset: (id) => void widget.resets.push(id),
    remove: (id) => void widget.removed.push(id),
  };
  return widget;
}

describe("the bot check a guest faces", () => {
  afterEach(() => {
    delete window.turnstile;
    vi.restoreAllMocks();
  });

  const slot = () => document.querySelector(".turnstile-slot")!;
  const FAILED = checkFailedMessage("failed", false);

  /** A guest ready to reserve, with no widget until a test supplies one. */
  async function unguarded(props: Parameters<typeof mountForm>[0] = {}) {
    const view = mountForm({ turnstileSiteKey: "site-key", ...props });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    await fillGuest(view.user);
    return view;
  }

  async function guarded(props: Parameters<typeof mountForm>[0] = {}) {
    const widget = fakeTurnstile();
    const view = await unguarded(props);
    await waitFor(() => expect(widget.options).not.toBeNull());
    return { ...view, widget };
  }

  /** Runs out the wait a held Reserve gives the check, without faking the timers. */
  async function waitOut(press: () => Promise<void>) {
    const timers = vi.spyOn(window, "setTimeout");
    await press();
    const wait = timers.mock.calls.find(([, ms]) => ms === CHECK_WAIT_MS);
    act(() => (wait![0] as () => void)());
  }

  // Past the 200ms the widget polls for its script, so a late load would have shown.
  it("loads nothing for someone only looking at the board", async () => {
    const widget = fakeTurnstile();
    mountForm({ turnstileSiteKey: "site-key" });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    await new Promise((r) => setTimeout(r, 500));
    expect(widget.options).toBeNull();
    expect(document.querySelector(".turnstile-slot")).toBeNull();
  });

  it("loads on the first touch of the form, even one that only picks a booth", async () => {
    const widget = fakeTurnstile();
    const { user } = mountForm({ turnstileSiteKey: "site-key" });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    await user.click(form.booth(2));
    await waitFor(() => expect(widget.slot).toBe(slot()));
  });

  it("renders into its slot, kept collapsed until Cloudflare shows a challenge", async () => {
    const { widget } = await guarded();
    expect(widget.slot).toBe(slot());
    expect(widget.options).toMatchObject({
      sitekey: "site-key",
      action: "turnstile-spin-v2",
      appearance: "interaction-only",
    });
    expect(slot().className).toBe("turnstile-slot ");
    widget.fire("before-interactive-callback");
    expect(slot().className).toBe("turnstile-slot is-challenging");
    // Nobody pressed Reserve, so the widget is not yet anyone's fault.
    expect(form.alerts()).toEqual([]);
    widget.fire("after-interactive-callback");
    expect(slot().className).toBe("turnstile-slot ");
  });

  it("holds a Reserve pressed before the token, then sends it with no second press", async () => {
    const { user, widget } = await guarded();
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    expect(form.reserve().disabled).toBe(true);
    // Nothing of Cloudflare's is on screen, so nothing is asked of the person.
    expect(form.alerts()).toEqual([]);
    expect(slot().className).toBe("turnstile-slot ");
    expect(server.posts).toEqual([]);

    widget.fire("callback", "tok-A");
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(server.posts).toHaveLength(1);
    expect(server.posts[0].turnstileToken).toBe("tok-A");
    expect(form.reserve().textContent).toBe("Reserve");
  });

  it("asks for the challenge only while Cloudflare shows one, and books once it is solved", async () => {
    const { user, widget } = await guarded();
    await user.click(form.reserve());
    widget.fire("before-interactive-callback");
    expect(slot().className).toBe("turnstile-slot is-challenging");
    expect(form.alerts()).toEqual([CHECK_PROMPT]);
    // "Below" has to be true: the prompt sits right over the widget.
    expect(document.querySelector("p.error")!.nextElementSibling).toBe(slot());
    expect(server.posts).toEqual([]);

    widget.fire("after-interactive-callback");
    widget.fire("callback", "tok-A");
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(form.alerts()).toEqual([]);
    expect(server.posts).toHaveLength(1);
    expect(server.posts[0].turnstileToken).toBe("tok-A");
  });

  it("sends the token it earned, then spends it and waits for the next booking's", async () => {
    const { user, widget } = await guarded();
    widget.fire("callback", "tok-A");
    await user.click(form.reserve());
    await waitFor(() => expect(form.banner()).not.toBe(""));
    expect(server.posts[0].turnstileToken).toBe("tok-A");
    expect(widget.resets).toEqual(["w-1"]);

    await waitFor(() => expect(form.reserve().disabled).toBe(false));
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    expect(form.alerts()).toEqual([]);
    expect(server.posts).toHaveLength(1);
    widget.fire("callback", "tok-B");
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(server.posts[1].turnstileToken).toBe("tok-B");
  });

  // The press that used to be refused: Reserve again while the widget re-runs.
  it("waits for a fresh token on the press right after a refusal", async () => {
    const { user, widget } = await guarded();
    server.replies.push({
      status: 403,
      body: { ok: false, error: "We couldn't verify that you're human." },
    });
    widget.fire("callback", "tok-A");
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual(["We couldn't verify that you're human."]),
    );
    expect(widget.resets).toEqual(["w-1"]);

    await waitFor(() => expect(form.reserve().disabled).toBe(false));
    await user.click(form.reserve());
    expect(form.alerts()).toEqual([]);
    expect(server.posts).toHaveLength(1);
    widget.fire("callback", "tok-B");
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(server.posts[1].turnstileToken).toBe("tok-B");
  });

  it("spends the token after a refusal too, since Cloudflare accepts it once", async () => {
    const { user, widget } = await guarded();
    server.replies.push({
      status: 409,
      body: { ok: false, error: "That time was just taken." },
    });
    widget.fire("callback", "tok-A");
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toContain("That time was just taken."),
    );
    expect(widget.resets).toEqual(["w-1"]);
  });

  it.each(["expired-callback", "error-callback", "timeout-callback"] as const)(
    "never sends a token lost to the %s, and waits for the next",
    async (lapse) => {
      const { user, widget } = await guarded();
      widget.fire("callback", "tok-A");
      widget.fire(lapse);
      await user.click(form.reserve());
      expect(form.reserve().textContent).toBe("Checking…");
      expect(server.posts).toEqual([]);
      widget.fire("callback", "tok-B");
      await waitFor(() => expect(server.posts).toHaveLength(1));
      expect(server.posts[0].turnstileToken).toBe("tok-B");
    },
  );

  it("names the check as the fault when it fails mid-wait, and tries afresh on the next press", async () => {
    const { user, widget } = await guarded();
    await user.click(form.reserve());
    widget.fire("error-callback", "600010");
    await waitFor(() => expect(form.alerts()).toEqual([FAILED]));
    expect(form.reserve().textContent).toBe("Reserve");
    expect(form.reserve().disabled).toBe(false);
    expect(server.posts).toEqual([]);
    expect(widget.resets).toEqual([]);

    await user.click(form.reserve());
    expect(widget.resets).toEqual(["w-1"]);
    expect(form.alerts()).toEqual([]);
    expect(form.reserve().textContent).toBe("Checking…");
    widget.fire("callback", "tok-B");
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0].turnstileToken).toBe("tok-B");
  });

  it("says nothing of a check that failed before anyone pressed Reserve, and retries it on the press", async () => {
    const { user, widget } = await guarded();
    widget.fire("error-callback", "300030");
    expect(form.alerts()).toEqual([]);
    await user.click(form.reserve());
    expect(widget.resets).toEqual(["w-1"]);
    expect(form.reserve().textContent).toBe("Checking…");
    expect(form.alerts()).toEqual([]);
    widget.fire("error-callback", "300030");
    await waitFor(() => expect(form.alerts()).toEqual([FAILED]));
    expect(server.posts).toEqual([]);
  });

  it("books on the widget's own retry when nobody had to be told", async () => {
    const { user, widget } = await guarded();
    widget.fire("error-callback", "600010");
    widget.fire("callback", "tok-A");
    await user.click(form.reserve());
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0].turnstileToken).toBe("tok-A");
    expect(form.alerts()).toEqual([]);
    // Recovered, so the next press waits on the spent token's reset and adds none.
    await waitFor(() => expect(form.reserve().disabled).toBe(false));
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    expect(widget.resets).toEqual(["w-1"]);
  });

  it("tells a blocked frame apart from a failed check", async () => {
    const { user, widget } = await guarded();
    await user.click(form.reserve());
    widget.fire("error-callback", "200500");
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("blocked", false)]),
    );
  });

  it("tells a browser Cloudflare does not support", async () => {
    const { user, widget } = await guarded();
    await user.click(form.reserve());
    widget.fire("unsupported-callback");
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("unsupported", false)]),
    );
    expect(server.posts).toEqual([]);
  });

  it("points at Google as the way round when sign-in is on", async () => {
    const { user, widget } = await guarded({ googleSignIn: true });
    await user.click(form.reserve());
    widget.fire("error-callback", "600010");
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("failed", true)]),
    );
    expect(form.alerts()[0]).toMatch(/Signing in with Google/);
  });

  it("says at once that the check could not load when its script was refused", async () => {
    const { user } = await unguarded();
    act(() => script.refuse?.());
    // Nobody asked yet.
    expect(form.alerts()).toEqual([]);
    await user.click(form.reserve());
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("blocked", false)]),
    );
    expect(form.reserve().textContent).toBe("Reserve");
    expect(form.reserve().disabled).toBe(false);
    expect(server.posts).toEqual([]);
  });

  it("answers a Reserve already waiting when the script is refused", async () => {
    const { user } = await unguarded();
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    act(() => script.refuse?.());
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("blocked", false)]),
    );
  });

  it("books after all once a refused script arrives", async () => {
    const { user } = await unguarded();
    act(() => script.refuse?.());
    const widget = fakeTurnstile();
    await waitFor(() => expect(widget.options).not.toBeNull());
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    // The widget only just started, so the press must not restart it.
    expect(widget.resets).toEqual([]);
    widget.fire("callback", "tok-A");
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0].turnstileToken).toBe("tok-A");
  });

  it("gives up on a script that never arrives, and calls it blocked", async () => {
    const { user } = await unguarded();
    await waitOut(() => user.click(form.reserve()));
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("blocked", false)]),
    );
    expect(form.reserve().disabled).toBe(false);
    expect(server.posts).toEqual([]);
  });

  it("gives up on a widget that never answers, and calls it slow", async () => {
    const { user, widget } = await guarded();
    await waitOut(() => user.click(form.reserve()));
    await waitFor(() =>
      expect(form.alerts()).toEqual([checkFailedMessage("slow", false)]),
    );
    expect(server.posts).toEqual([]);
    // Too late for that press, but the token is kept for the next.
    widget.fire("callback", "tok-A");
    await user.click(form.reserve());
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0].turnstileToken).toBe("tok-A");
  });

  it("drops a held Reserve when the booking was changed during the wait", async () => {
    const { user, widget } = await guarded();
    await user.click(form.reserve());
    await user.click(screen.getByRole("button", { name: "30 min" }));
    expect(form.pick()).toBe("09:00-09:30");
    widget.fire("callback", "tok-A");
    await waitFor(() => expect(form.reserve().textContent).toBe("Reserve"));
    expect(server.posts).toEqual([]);
    expect(form.alerts()).toEqual([]);

    // The token is still unspent, so the next press goes straight out.
    await user.click(form.reserve());
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0]).toMatchObject({
      end: "09:30",
      turnstileToken: "tok-A",
    });
  });

  it("waits for Cloudflare's script, which loads after the form", async () => {
    const { user } = mountForm({ turnstileSiteKey: "site-key" });
    await waitFor(() => expect(form.pick()).toBe("09:00-10:00"));
    await fillGuest(user);
    const widget = fakeTurnstile();
    await waitFor(() => expect(widget.slot).toBe(slot()));
  });

  it("books a Reserve pressed before the script had loaded", async () => {
    const { user } = await unguarded();
    await user.click(form.reserve());
    expect(form.reserve().textContent).toBe("Checking…");
    const widget = fakeTurnstile();
    await waitFor(() => expect(widget.options).not.toBeNull());
    widget.fire("callback", "tok-A");
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0].turnstileToken).toBe("tok-A");
  });

  it("removes the widget when the form goes", async () => {
    const { widget, unmount } = await guarded();
    unmount();
    expect(widget.removed).toEqual(["w-1"]);
  });

  it("lets go of a Reserve still waiting when the form goes", async () => {
    const { user, widget, unmount } = await guarded();
    const timers = vi.spyOn(window, "setTimeout");
    const cleared = vi.spyOn(window, "clearTimeout");
    await user.click(form.reserve());
    const at = timers.mock.calls.findIndex(([, ms]) => ms === CHECK_WAIT_MS);
    unmount();
    // The wait's own timer is stopped, so nothing fires into a form that is gone.
    expect(cleared).toHaveBeenCalledWith(timers.mock.results[at].value);
    widget.fire("callback", "tok-A");
    await new Promise((r) => setTimeout(r, 50));
    expect(server.posts).toEqual([]);
    expect(rejections).toEqual([]);
  });
});

describe("the clock beside the time fields", () => {
  it("is drawn inline, outlined and hidden from assistive technology", async () => {
    await ready();
    const clock = document.querySelector<SVGElement>("svg.tp-clock")!;
    expect(clock.getAttribute("aria-hidden")).toBe("true");
    expect(clock.getAttribute("focusable")).toBe("false");
    expect(clock.getAttribute("fill")).toBe("none");
    expect(clock.getAttribute("stroke")).toBe("currentColor");
    expect(clock.querySelector("circle")?.getAttribute("r")).toBe("10");
    expect(clock.querySelector("path")?.getAttribute("d")).toBe("M12 6v6l4 2");
  });
});

describe("the quick length buttons", () => {
  const length = (minutes: number) =>
    screen.getByRole<HTMLButtonElement>("button", { name: `${minutes} min` });

  it("sets the end that long after the start, leaving the start alone", async () => {
    const { user } = await ready();
    await user.click(length(30));
    expect(form.pick()).toBe("09:00-09:30");
    expect(length(30).getAttribute("aria-pressed")).toBe("true");
    expect(length(15).getAttribute("aria-pressed")).toBe("false");
    await user.click(length(15));
    expect(form.pick()).toBe("09:00-09:15");
    await user.click(length(45));
    expect(form.pick()).toBe("09:00-09:45");
  });

  it("books the length it set", async () => {
    const { user } = await ready();
    await fillGuest(user);
    await user.click(length(45));
    await user.click(form.reserve());
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0]).toMatchObject({ start: "09:00", end: "09:45" });
  });

  it("follows a moved start", async () => {
    const { user } = await ready();
    await user.click(document.getElementById("start-hours")!);
    await user.keyboard("{ArrowUp}");
    expect(form.pick()).toBe("10:00-11:00");
    await user.click(length(15));
    expect(form.pick()).toBe("10:00-10:15");
  });

  it("is off for a length that would run into the next booking", async () => {
    server.taken = () => [{ start: "09:30", end: "10:00", label: "Booked" }];
    mountForm();
    await waitFor(() => expect(form.pick()).toBe("09:00-09:30"));
    // The buttons follow the start the form records a render after the fields show it.
    await waitFor(() => expect(length(45).disabled).toBe(true));
    expect(length(15).disabled).toBe(false);
    expect(length(30).disabled).toBe(false);
  });

  it("offers only lengths a booking may have", async () => {
    mountForm({ minReservationMinutes: 30 });
    // Waits for the buttons, not the fields, which show the range a render earlier.
    await screen.findByRole("button", { name: "30 min" });
    expect(screen.queryByRole("button", { name: "15 min" })).toBeNull();
    expect(length(30)).toBeTruthy();
    expect(length(45)).toBeTruthy();
  });
});
