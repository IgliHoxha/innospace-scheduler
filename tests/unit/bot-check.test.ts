import { describe, expect, it } from "vitest";
import {
  CHECK_PROMPT,
  checkFailedMessage,
  checkFailureFor,
  type CheckFailure,
} from "@/lib/bot-check";

const REASONS: CheckFailure[] = ["blocked", "unsupported", "slow", "failed"];

describe("checkFailureFor", () => {
  it("reads Cloudflare's frame-load code as a blocked check", () => {
    expect(checkFailureFor("200500")).toBe("blocked");
    expect(checkFailureFor(200500)).toBe("blocked");
  });

  // Only the frame failing to load is a blocker's doing: the rest of the family is the clock.
  it.each(["600010", "300030", "110600", "110200", "200100", "400020"])(
    "reads %s as a failed check",
    (code) => expect(checkFailureFor(code)).toBe("failed"),
  );

  it("reads a missing or unreadable code as a failed check", () => {
    for (const code of [undefined, null, "", {}, "blocked"]) {
      expect(checkFailureFor(code)).toBe("failed");
    }
  });
});

describe("checkFailedMessage", () => {
  it("has its own advice for every reason", () => {
    const said = REASONS.map((r) => checkFailedMessage(r, false));
    expect(new Set(said).size).toBe(REASONS.length);
    for (const line of said) expect(line).toMatch(/human check|are human/);
  });

  it("sends a blocked check to the blocker and a reload, the one fix a press cannot make", () => {
    expect(checkFailedMessage("blocked", false)).toBe(
      "The human check could not load. Switch off any ad blocker or VPN for this page, then reload it.",
    );
  });

  it("invites another press wherever one can help", () => {
    expect(checkFailedMessage("failed", false)).toMatch(/Press Reserve/);
    expect(checkFailedMessage("slow", false)).toMatch(/press Reserve again/);
    expect(checkFailedMessage("unsupported", false)).not.toMatch(/Reserve/);
  });

  it("names Google as the way round only when sign-in is on", () => {
    for (const reason of REASONS) {
      const plain = checkFailedMessage(reason, false);
      expect(plain).not.toMatch(/Google/);
      expect(checkFailedMessage(reason, true)).toBe(
        `${plain} Signing in with Google above skips this check.`,
      );
    }
  });

  // The old wording promised a widget "below" when none was drawn: these promise nothing on screen.
  it("never points at a widget, which a failure does not draw", () => {
    for (const reason of REASONS) {
      expect(checkFailedMessage(reason, true)).not.toMatch(/below/);
    }
  });
});

describe("CHECK_PROMPT", () => {
  it("says the booking follows the challenge, so nobody presses Reserve twice", () => {
    expect(CHECK_PROMPT).toBe(
      "Please complete the human check below to finish your reservation.",
    );
  });
});
