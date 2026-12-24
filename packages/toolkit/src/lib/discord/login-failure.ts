import { z } from "zod";

/**
 * Every login failure is reported as one of these. Discord's response bodies and
 * SDK errors can carry the credential-bearing request, so they never leave here.
 * The daemon has no stdio; its exit code tells the starting process which one.
 */
const FAILURES = {
  captcha: { exitCode: 71, text: "Discord asked for a captcha" },
  mfa: { exitCode: 72, text: "Discord asked for a second factor" },
  "verification-required": {
    exitCode: 73,
    text: "Discord wants this login confirmed by email or phone",
  },
  "bad-credentials": {
    exitCode: 74,
    text: "Discord rejected the email or password",
  },
  "account-restricted": {
    exitCode: 75,
    text: "Discord disabled or suspended this account",
  },
  "session-expired": {
    exitCode: 76,
    text: "Discord no longer accepts the saved session",
  },
  network: { exitCode: 77, text: "Discord could not be reached" },
  unknown: { exitCode: 78, text: "Discord refused without a known reason" },
} as const;

export type DiscordLoginFailure = keyof typeof FAILURES;

const REASONS = [
  "captcha",
  "mfa",
  "verification-required",
  "bad-credentials",
  "account-restricted",
  "session-expired",
  "network",
  "unknown",
] as const satisfies readonly DiscordLoginFailure[];

export class DiscordLoginError extends Error {
  readonly exitCode: number;

  constructor(
    readonly reason: DiscordLoginFailure,
    detail = "",
  ) {
    super(
      `Discord login failed [${reason}]: ${FAILURES[reason].text}; no session was created${detail}`,
    );
    this.name = "DiscordLoginError";
    this.exitCode = FAILURES[reason].exitCode;
  }
}

export function discordLoginErrorForExit(
  exitCode: number,
  detail: string,
): DiscordLoginError | undefined {
  const reason = REASONS.find((name) => FAILURES[name].exitCode === exitCode);
  return reason === undefined
    ? undefined
    : new DiscordLoginError(reason, detail);
}

const LoginBody = z.object({
  code: z.number().optional(),
  mfa: z.boolean().optional(),
  captcha_key: z.unknown().optional(),
  captcha_sitekey: z.unknown().optional(),
  suspended_user_token: z.unknown().optional(),
  errors: z.unknown().optional(),
});

const FieldErrors = z.record(
  z.string(),
  z.object({ _errors: z.array(z.object({ code: z.string() })) }),
);

const REASON_BY_CODE = new Map<number | string, DiscordLoginFailure>([
  [20_011, "account-restricted"], // marked for deletion
  [20_013, "account-restricted"], // disabled
  [40_002, "verification-required"],
  [70_007, "verification-required"], // new location, phone
  ["ACCOUNT_LOGIN_VERIFICATION_EMAIL", "verification-required"],
  ["INVALID_LOGIN", "bad-credentials"],
  [60_008, "mfa"], // wrong one-time code
]);

/** Classify a response that carried no session. */
export function discordLoginResponseFailure(
  status: number,
  raw: unknown,
): DiscordLoginFailure {
  if (status === 429 || status >= 500) return "network";
  const parsed = LoginBody.safeParse(raw);
  if (!parsed.success) return "unknown";
  const body = parsed.data;
  if (body.captcha_key !== undefined || body.captcha_sitekey !== undefined)
    return "captcha";
  if (body.suspended_user_token !== undefined) return "account-restricted";
  if (body.mfa === true) return "mfa";
  const fields = FieldErrors.safeParse(body.errors);
  const codes = [
    body.code,
    ...Object.values(fields.success ? fields.data : {}).flatMap((field) =>
      field._errors.map((entry) => entry.code),
    ),
  ];
  for (const code of codes) {
    const reason = code === undefined ? undefined : REASON_BY_CODE.get(code);
    if (reason !== undefined) return reason;
  }
  return "unknown";
}

const RejectedRequest = z.object({
  httpStatus: z.number(),
  code: z.unknown(),
  captcha: z.unknown(),
  message: z.string(),
});

/**
 * Classify what the SDK throws for a refused login request. It keeps Discord's
 * status and numeric code but only the text of form errors, never their codes.
 */
export function discordLoginErrorFailure(error: unknown): DiscordLoginFailure {
  const parsed = RejectedRequest.safeParse(error);
  // Anything else failed before Discord answered.
  if (!parsed.success) return "network";
  const { httpStatus, code, captcha, message } = parsed.data;
  if ((captcha ?? null) !== null || message.includes("captcha-required"))
    return "captcha";
  if (/login or password is invalid/i.test(message)) return "bad-credentials";
  if (/new login location|check your e-?mail/i.test(message))
    return "verification-required";
  // A suspended account is a 403 whose body has a token and no error code.
  if (httpStatus === 403 && code === undefined && message !== "")
    return "account-restricted";
  return discordLoginResponseFailure(httpStatus, { code });
}

/** Classify a rejected gateway login; the SDK reports close code 4004 by name. */
export function discordGatewayFailure(error: unknown): DiscordLoginFailure {
  if (error instanceof DiscordLoginError) return error.reason;
  if (!(error instanceof Error)) return "unknown";
  const code = "code" in error ? String(error.code) : "";
  if (code === "TOKEN_INVALID" || error.message === "TOKEN_INVALID")
    return "session-expired";
  return /^(?:E[A-Z]+|UND_ERR_\w+)$/.test(code) ||
    error.name === "AbortError" ||
    error.name === "TimeoutError"
    ? "network"
    : "unknown";
}
