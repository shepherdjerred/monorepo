import { chromium, type Browser } from "playwright";
import { saveMonarchSession } from "#lib/monarch/session.ts";
import { syncSessionToOnePassword } from "#lib/monarch/onepassword-sync.ts";

const APP_URL = "https://app.monarch.com/login";
const GRAPHQL_HOSTNAME = "api.monarch.com";
const SESSION_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const SHOULD_SYNC_ONEPASSWORD = process.argv.includes("--sync-1password");

type CapturedHeaders = {
  origin?: string | undefined;
  referer?: string | undefined;
  "user-agent"?: string | undefined;
  "x-csrftoken"?: string | undefined;
  "monarch-client"?: string | undefined;
  "monarch-client-version"?: string | undefined;
};

const browser = await launchBrowser();
const context = await browser.newContext();
const page = await context.newPage();

console.log("Opening Monarch. Log in normally in the browser window.");
console.log("Waiting for a Monarch GraphQL session...");

let saved = false;
let saving = false;
let capturedHeaders: CapturedHeaders = {};
let resolveSaved: () => void;
let rejectSaved: (error: Error) => void;
const savedSession = new Promise<void>((resolve, reject) => {
  resolveSaved = resolve;
  rejectSaved = reject;
});

page.on("request", async (request) => {
  if (saved || saving) return;
  if (request.method() !== "POST") return;
  if (!isGraphQlRequestUrl(request.url())) return;

  saving = true;
  const headers = request.headers();
  capturedHeaders = pickHeaders(headers);

  try {
    const cookies = await context.cookies([
      "https://api.monarch.com",
      "https://app.monarch.com",
    ]);
    const hasCsrf =
      capturedHeaders["x-csrftoken"] !== undefined ||
      cookies.some((cookie) => cookie.name === "csrftoken");
    const hasSession = cookies.some(
      (cookie) => cookie.name === "sessionid" || cookie.name === "session_id",
    );

    if (!hasCsrf || !hasSession) {
      saving = false;
      return;
    }

    saved = true;
    const session = {
      createdAt: new Date().toISOString(),
      cookies,
      headers: compactHeaders(capturedHeaders),
    };
    await saveMonarchSession(session);
    console.log("Saved Monarch session to .monarch-session.json");
    if (SHOULD_SYNC_ONEPASSWORD) {
      const synced = await syncSessionToOnePassword(session);
      console.log(
        `${synced.action === "created" ? "Created" : "Updated"} 1Password item "${synced.title}" (id: ${synced.itemId}, cookies: ${String(synced.cookieCount)})`,
      );
    }
    resolveSaved();
  } catch (error: unknown) {
    saving = false;
    const message = error instanceof Error ? error.message : String(error);
    rejectSaved(new Error(message));
  }
});

await page.goto(APP_URL);
try {
  await withTimeout(
    savedSession,
    SESSION_WAIT_TIMEOUT_MS,
    `Timed out waiting for a Monarch GraphQL session after ${String(SESSION_WAIT_TIMEOUT_MS)}ms`,
  );
} finally {
  await browser.close();
}

function isGraphQlRequestUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.hostname === GRAPHQL_HOSTNAME &&
      (url.pathname === "/graphql" || url.pathname === "/graphql/")
    );
  } catch {
    return false;
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

function pickHeaders(headers: Record<string, string>): CapturedHeaders {
  return {
    origin: headers["origin"],
    referer: headers["referer"],
    "user-agent": headers["user-agent"],
    "x-csrftoken": headers["x-csrftoken"],
    "monarch-client": headers["monarch-client"],
    "monarch-client-version": headers["monarch-client-version"],
  };
}

function compactHeaders(headers: CapturedHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== "") {
      result[key] = value;
    }
  }
  return result;
}

async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ channel: "chrome", headless: false });
  } catch {
    return chromium.launch({ headless: false });
  }
}
