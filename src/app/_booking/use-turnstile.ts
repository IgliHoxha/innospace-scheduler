import { useCallback, useEffect, useRef, useState } from "react";
import {
  checkFailureFor,
  type CheckFailure,
  type CheckResult,
} from "@/lib/bot-check";

declare global {
  interface Window {
    // Injected by Cloudflare's Turnstile script when the booking widget is on.
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          appearance?: "always" | "execute" | "interaction-only";
          theme?: "light" | "dark" | "auto";
          callback?: (token: string) => void;
          "error-callback"?: (code?: string) => void;
          "expired-callback"?: () => void;
          "timeout-callback"?: () => void;
          "unsupported-callback"?: () => void;
          "before-interactive-callback"?: () => void;
          "after-interactive-callback"?: () => void;
        },
      ) => string;
      reset: (widget?: string) => void;
      remove: (widget?: string) => void;
    };
  }
}

/** How long Reserve waits on a check that has said nothing at all. */
export const CHECK_WAIT_MS = 20_000;

/** The bot check's widget and token; inert while `siteKey` is unset. */
export function useTurnstile(siteKey: string | undefined) {
  const [token, setToken] = useState("");
  // Turnstile reserves its box, so the slot stays collapsed until challenged.
  const [challenging, setChallenging] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  // The same token for a Reserve already waiting, which no later render reaches.
  const tokenRef = useRef("");
  // Why the widget last gave up, until a token proves it recovered.
  const failureRef = useRef<CheckFailure | null>(null);
  // The one Reserve waiting on the widget, told how its wait ended.
  const waiterRef = useRef<((result: CheckResult) => void) | null>(null);

  const keep = useCallback((value: string) => {
    tokenRef.current = value;
    setToken(value);
  }, []);

  const settle = useCallback((result: CheckResult) => {
    const waiter = waiterRef.current;
    waiterRef.current = null;
    waiter?.(result);
  }, []);

  const fail = useCallback(
    (reason: CheckFailure) => {
      failureRef.current = reason;
      settle({ ok: false, reason });
    },
    [settle],
  );

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    let id: string | null = null;

    // The script is lazy, so poll for it rather than racing its load event.
    const render = () => {
      if (cancelled) return;
      const ts = window.turnstile;
      if (!ts || !slotRef.current) {
        window.setTimeout(render, 200);
        return;
      }
      // A script that arrived after all is no longer the reason there is no token.
      failureRef.current = null;
      id = ts.render(slotRef.current, {
        sitekey: siteKey,
        action: "turnstile-spin-v2",
        appearance: "interaction-only",
        theme: "light",
        callback: (t) => {
          failureRef.current = null;
          keep(t);
          setChallenging(false);
          settle({ ok: true, token: t });
        },
        // This mode draws nothing for a failure, so the form has to say it.
        "error-callback": (code) => {
          keep("");
          fail(checkFailureFor(code));
        },
        // A token that expired or timed out is no longer spendable; the widget runs again by itself.
        "expired-callback": () => keep(""),
        "timeout-callback": () => keep(""),
        "unsupported-callback": () => fail("unsupported"),
        // The only reliable "I am about to show something" signal there is.
        "before-interactive-callback": () => setChallenging(true),
        "after-interactive-callback": () => setChallenging(false),
      });
      widgetIdRef.current = id;
    };
    render();

    return () => {
      cancelled = true;
      try {
        if (id && window.turnstile) window.turnstile.remove(id);
      } catch {
        /* widget already gone */
      }
      widgetIdRef.current = null;
      failureRef.current = null;
      keep("");
      setChallenging(false);
      settle({ ok: false, reason: "gone" });
    };
  }, [siteKey, keep, settle, fail]);

  /** A token is single-use, so a retry or second booking needs a fresh one. */
  const spend = useCallback(() => {
    keep("");
    window.turnstile?.reset(widgetIdRef.current ?? undefined);
  }, [keep]);

  /** The token, waited for while the widget works: it ends in one, or in why there is none. */
  const earn = useCallback((): Promise<CheckResult> => {
    if (tokenRef.current) {
      return Promise.resolve({ ok: true, token: tokenRef.current });
    }
    // Nothing here can fetch a script the browser refused.
    if (failureRef.current === "blocked" && !window.turnstile) {
      return Promise.resolve({ ok: false, reason: "blocked" });
    }
    // A press is a fresh try, sooner than the widget's own retry.
    if (failureRef.current) {
      failureRef.current = null;
      window.turnstile?.reset(widgetIdRef.current ?? undefined);
    }
    settle({ ok: false, reason: "gone" });
    return new Promise((resolve) => {
      // A script still missing by now was blocked; a widget still silent is slow.
      const timer = window.setTimeout(
        () => fail(window.turnstile ? "slow" : "blocked"),
        CHECK_WAIT_MS,
      );
      waiterRef.current = (result) => {
        window.clearTimeout(timer);
        resolve(result);
      };
    });
  }, [settle, fail]);

  /** Cloudflare's script failed to load, which no widget will ever report. */
  const blocked = useCallback(() => fail("blocked"), [fail]);

  return { token, challenging, slotRef, spend, earn, blocked };
}
