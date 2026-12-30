// Throwaway credentials, named "fixture-*" so scanners do not flag them.

export const ADMIN_USER = "fixture-admin";
export const ADMIN_PASS = "fixture-admin-pass";

/** The DASHBOARD_* baseline tests/setup.ts installs for every test. */
export const DEFAULT_ADMIN_USER = "admin";
export const DEFAULT_ADMIN_PASS = "change-me";

/** Dummy HMAC signing secrets (AUTH_SECRET); the two must differ. */
export const SIGNING = "fixture-signing-a";
export const SIGNING_ALT = "fixture-signing-b";

/** Dummy Telegram bot token, the chat it alerts and its webhook's secret. */
export const BOT_TOKEN = "fixture-bot-token";
export const BOT_CHAT = "-1001234";
export const WEBHOOK_SECRET = "fixture-webhook-secret";

/** Dummy partner API key and the spaces it may reserve, over the baseline booths. */
export const PARTNER_KEY = "fixture-partner-key";
export const PARTNER_SPACES =
  "call-booth:booth-1|booth-2,interview-room:booth-3";
export const PARTNER_CANCEL_URL =
  "https://bookings.example.test/api/scheduler/cancel";
