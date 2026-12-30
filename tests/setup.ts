import { afterEach, vi } from "vitest";
import { cleanupTmp } from "./helpers/app";
import { settleAfter } from "./helpers/after";
import {
  DEFAULT_ADMIN_PASS,
  DEFAULT_ADMIN_USER,
  SIGNING,
} from "./helpers/fixtures";

// Required vars have no code default, so the suite supplies a baseline.
const REQUIRED_BASELINE: Record<string, string> = {
  AUTH_SECRET: SIGNING,
  SCHEDULER_BOOTHS: "booth-1:Booth 1:2,booth-2:Booth 2:4,booth-3:Booth 3:6",
  RESERVATION_WINDOW_DAYS: "14",
  TIME_STEP_MINUTES: "5",
  MIN_RESERVATION_MINUTES: "15",
  AUTO_APPROVE_MAX_HOURS: "2",
  DASHBOARD_USERNAME: DEFAULT_ADMIN_USER,
  DASHBOARD_PASSWORD: DEFAULT_ADMIN_PASS,
  LOGIN_MAX_ATTEMPTS: "5",
  LOGIN_BLOCK_SECONDS: "60",
  LOGIN_MAX_LOCKOUTS: "10",
  LOGIN_IP_MAX_ATTEMPTS: "20",
  LOGIN_IP_BLOCK_SECONDS: "60",
  EMAIL_FROM: "onboarding@resend.dev",
  APP_BASE_URL: "https://scheduler.example.test",
  EMAIL_SIGNOFF_NAME: "Test Signer",
  BUSINESS_NAME: "Test Org",
  BUSINESS_PHONE: "+000 000",
  BUSINESS_EMAIL: "hello@test.test",
  BUSINESS_WEBSITE_URL: "https://test.test",
};
for (const [key, value] of Object.entries(REQUIRED_BASELINE)) {
  process.env[key] = value;
}

// Optional flags stay off for determinism; loadDb() sets DATA_FILE per test.
for (const key of [
  "RESEND_API_KEY",
  "EMAIL_REPLY_TO",
  "ALLOWED_ORIGINS",
  "TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
  "SLACK_WEBHOOK_URL",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "TELEGRAM_WEBHOOK_SECRET",
  "TRUSTED_PROXY_SECRET",
  "PARTNER_API_KEY",
  "PARTNER_SPACES",
  "PARTNER_CANCEL_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "DATA_FILE",
  "SKIP_BUILD_CHECKS",
]) {
  delete process.env[key];
}

// Retired vars a shell may still export: unset, so no test depends on the caller.
for (const key of ["OPEN_HOUR", "CLOSE_HOUR"]) {
  delete process.env[key];
}

// Next's after() needs a live request, so tests queue its tasks for settleAfter().
vi.mock("next/server", async (importOriginal) => {
  const real = await importOriginal<typeof import("next/server")>();
  const { runAfter } = await import("./helpers/after");
  return { ...real, after: runAfter };
});

// Mocks survive vi.resetModules(), so clear history but keep implementations.
afterEach(async () => {
  // Settled first, so one test's late notice never lands in the next one's mocks.
  await settleAfter();
  vi.clearAllMocks();
  cleanupTmp();
});
