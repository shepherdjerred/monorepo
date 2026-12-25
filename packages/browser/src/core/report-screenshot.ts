import type { Page } from "patchright-core";
import type { ReportScreenshot } from "#contract/report-schemas.ts";
import { reportText } from "./report-redaction.ts";

const CAPTURE_TIMEOUT_MS = 3000;

/** Whole names, so that a postal or discount code does not hide the page. */
const CODE_FIELD_NAMES = ["code", "pin", "otc", "mfa"];
const SECRET_NAME_PARTS = [
  "otp",
  "passw",
  "passcode",
  "2fa",
  "verif",
  "authcode",
  "auth_code",
  "auth-code",
  "securitycode",
  "security_code",
  "security-code",
];
const SECRET_LABEL_PARTS = [
  "verification code",
  "security code",
  "authentication code",
  "one-time",
];

/** Fields whose value, or a code next to them, must not reach a picture. */
const SECRET_FIELD_SELECTOR = [
  'input[type="password" i]',
  ...["current-password", "new-password", "one-time-code"].map(
    (token) => `input[autocomplete~="${token}" i]`,
  ),
  ...["name", "id"].flatMap((attribute) => [
    ...CODE_FIELD_NAMES.map((name) => `input[${attribute}="${name}" i]`),
    ...SECRET_NAME_PARTS.map((part) => `input[${attribute}*="${part}" i]`),
  ]),
  ...["aria-label", "placeholder"].flatMap((attribute) =>
    SECRET_LABEL_PARTS.map((part) => `input[${attribute}*="${part}" i]`),
  ),
].join(", ");

type CapturedScreenshot = {
  readonly screenshot: ReportScreenshot;
  readonly image: Buffer | null;
};

/** Locators also search open shadow roots, where Reddit keeps its forms. */
async function showsSecretField(page: Page): Promise<boolean> {
  const counts = await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame.locator(SECRET_FIELD_SELECTOR).filter({ visible: true }).count(),
      ),
  );
  return counts.some((count) => count > 0);
}

async function capture(page: Page): Promise<CapturedScreenshot> {
  const withheld: CapturedScreenshot = {
    screenshot: {
      status: "withheld",
      reason: "The page showed a password or one-time-code field",
    },
    image: null,
  };
  if (await showsSecretField(page)) return withheld;
  const image = await page.screenshot({
    type: "jpeg",
    quality: 70,
    timeout: CAPTURE_TIMEOUT_MS,
  });
  // A login form may have appeared while the picture was taken.
  if (await showsSecretField(page)) return withheld;
  return { screenshot: { status: "saved" }, image };
}

/** Pictures the visible page, or says why there is no picture. */
export async function captureReportScreenshot(
  page: Page,
): Promise<CapturedScreenshot> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    timeout.reject(new Error("The page did not answer in time"));
  }, CAPTURE_TIMEOUT_MS);
  try {
    return await Promise.race([capture(page), timeout.promise]);
  } catch (error) {
    return {
      screenshot: {
        status: "unavailable",
        reason: reportText(
          error instanceof Error ? error.message : String(error),
        ),
      },
      image: null,
    };
  } finally {
    clearTimeout(timer);
  }
}
