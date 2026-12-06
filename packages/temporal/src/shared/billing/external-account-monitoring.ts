import { z } from "zod/v4";

const ANTI_CAPTCHA_BALANCE_URL = "https://api.anti-captcha.com/getBalance";
const AIRVPN_USERINFO_URL = "https://airvpn.org/api/userinfo/?format=json";
const REQUEST_TIMEOUT_MS = 30_000;

const AntiCaptchaBalanceResponseSchema = z.object({
  errorId: z.number().int(),
  balance: z.coerce.number().nonnegative().optional(),
  errorCode: z.string().optional(),
  errorDescription: z.string().optional(),
});

const AirVpnUserInfoResponseSchema = z.object({
  result: z.string(),
  user: z
    .object({
      premium: z.boolean(),
      expiration_unix: z.coerce.number().int().nonnegative(),
      expiration_days: z.coerce.number().int(),
      expiration_date: z.string(),
    })
    .optional(),
});

export type AntiCaptchaBalanceSnapshot = {
  balanceUsd: number;
};

export type AirVpnAccountSnapshot = {
  premium: boolean;
  expirationUnixSeconds: number;
  expirationDays: number;
  expirationDate: string;
};

export type ExternalAccountSnapshot = {
  observedAt: string;
  antiCaptcha: AntiCaptchaBalanceSnapshot | null;
  airVpn: AirVpnAccountSnapshot | null;
};

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function combinedSignal(cancellationSignal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return cancellationSignal === undefined
    ? timeout
    : AbortSignal.any([cancellationSignal, timeout]);
}

export async function fetchAntiCaptchaBalance(input: {
  apiKey: string;
  cancellationSignal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<AntiCaptchaBalanceSnapshot> {
  const fetchFn = input.fetchImpl ?? fetch;
  const response = await fetchFn(ANTI_CAPTCHA_BALANCE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientKey: input.apiKey }),
    signal: combinedSignal(input.cancellationSignal),
  });
  if (!response.ok) {
    throw new Error(`Anti-Captcha getBalance HTTP ${String(response.status)}`);
  }
  const parsed = AntiCaptchaBalanceResponseSchema.parse(await response.json());
  if (parsed.errorId !== 0) {
    const detail =
      parsed.errorCode ??
      parsed.errorDescription ??
      `errorId=${String(parsed.errorId)}`;
    throw new Error(`Anti-Captcha getBalance failed: ${detail}`);
  }
  if (parsed.balance === undefined) {
    throw new Error("Anti-Captcha getBalance response omitted balance");
  }
  return { balanceUsd: parsed.balance };
}

export async function fetchAirVpnUserInfo(input: {
  apiKey: string;
  cancellationSignal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<AirVpnAccountSnapshot> {
  const fetchFn = input.fetchImpl ?? fetch;
  const response = await fetchFn(AIRVPN_USERINFO_URL, {
    method: "GET",
    headers: {
      accept: "application/json",
      "API-KEY": input.apiKey,
    },
    signal: combinedSignal(input.cancellationSignal),
  });
  if (!response.ok) {
    throw new Error(`AirVPN userinfo HTTP ${String(response.status)}`);
  }
  const parsed = AirVpnUserInfoResponseSchema.parse(await response.json());
  if (parsed.result !== "ok") {
    throw new Error(`AirVPN userinfo failed: result=${parsed.result}`);
  }
  if (parsed.user === undefined) {
    throw new Error("AirVPN userinfo response omitted user object");
  }
  return {
    premium: parsed.user.premium,
    expirationUnixSeconds: parsed.user.expiration_unix,
    expirationDays: parsed.user.expiration_days,
    expirationDate: parsed.user.expiration_date,
  };
}
