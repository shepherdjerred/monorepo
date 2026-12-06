import { ApplicationFailure } from "@temporalio/common";
import type { z } from "zod";

export type AnalyticsFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const ANALYTICS_HTTP_TIMEOUT_MS = 60_000;

export function redactSecrets(
  text: string,
  secrets: readonly string[],
): string {
  let redacted = text;
  for (const secret of secrets) {
    if (secret.length > 0) {
      redacted = redacted.replaceAll(secret, "<redacted>");
    }
  }
  return redacted;
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/u, "");
}

export function readTrimmedEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

export function findMissingEnv(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
): string[] {
  return names.filter((name) => readTrimmedEnv(env, name) === undefined);
}

export async function postAnalyticsInternal<T extends z.ZodType>(input: {
  readonly baseUrl: string;
  readonly path: string;
  readonly internalToken: string;
  readonly body: unknown;
  readonly responseSchema: T;
  readonly fetchImpl: AnalyticsFetch;
}): Promise<z.infer<T>> {
  const url = `${normalizeBaseUrl(input.baseUrl)}${input.path}`;
  const response = await input.fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.internalToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(input.body),
    signal: AbortSignal.timeout(ANALYTICS_HTTP_TIMEOUT_MS),
  });
  const rawText = redactSecrets(await response.text(), [input.internalToken]);
  if (!response.ok) {
    const snippet = rawText.slice(0, 500);
    const message = `Analytics POST ${input.path} failed with HTTP ${String(response.status)}: ${snippet}`;
    if (response.status === 401 || response.status === 403) {
      throw ApplicationFailure.nonRetryable(message, "AnalyticsAuthError");
    }
    if (response.status === 400) {
      throw ApplicationFailure.nonRetryable(message, "AnalyticsContractError");
    }
    throw new Error(message);
  }
  let jsonBody: unknown;
  try {
    jsonBody = JSON.parse(rawText);
  } catch {
    throw new Error(
      `Analytics POST ${input.path} returned invalid JSON: ${rawText.slice(0, 200)}`,
    );
  }
  return input.responseSchema.parse(jsonBody);
}
