/**
 * Structured App Store Connect release readiness execution helpers.
 */
import { z } from "zod";
import { redactSecretValues } from "./asc-internal.ts";
import type { ProcessRunner, RunOptions } from "./runner.ts";

export type ReadinessContext = {
  readonly runner: ProcessRunner;
  readonly runOptions: RunOptions;
  readonly secrets: readonly string[];
};

export type DeveloperIdCheckResult = {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly actionRequired: boolean;
  readonly raw: unknown;
  readonly stderr?: string | undefined;
};

export type AppValidateResult = {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly appId: string;
  readonly raw: unknown;
  readonly stderr?: string | undefined;
};

export type AgreementsStatusResult = {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly appleId: string;
  readonly pending: boolean;
  readonly pendingAgreementIds: readonly string[];
  readonly raw: unknown;
  readonly stderr?: string | undefined;
};

const DeveloperIdCheckSchema = z
  .object({
    actionRequired: z.boolean().optional(),
  })
  .loose();

const AgreementsStatusSchema = z
  .object({
    pending: z.boolean().optional(),
    pendingAgreementIds: z.array(z.string()).optional(),
  })
  .loose();

function tryParseJson(raw: string): {
  readonly parsed: boolean;
  readonly value: unknown;
} {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { parsed: false, value: undefined };
  try {
    return { parsed: true, value: JSON.parse(trimmed) };
  } catch {
    return { parsed: false, value: undefined };
  }
}

export async function executeDeveloperIdCheck(
  context: ReadinessContext,
  command: readonly string[],
): Promise<DeveloperIdCheckResult> {
  const result = await context.runner(command, {
    ...context.runOptions,
    output: "capture",
  });
  const json = tryParseJson(result.stdout);
  if (result.exitCode === 0 && !json.parsed) {
    throw new Error(
      "asc certificates developer-id-check exited 0 without valid JSON output",
    );
  }
  const parsed = json.parsed
    ? DeveloperIdCheckSchema.safeParse(json.value)
    : undefined;
  const actionRequired =
    parsed?.success === true && parsed.data.actionRequired !== undefined
      ? parsed.data.actionRequired
      : result.exitCode !== 0;
  const stderr = redactSecretValues(result.stderr, context.secrets).trim();
  return {
    ok: result.exitCode === 0 && !actionRequired,
    exitCode: result.exitCode,
    actionRequired,
    raw: json.value,
    ...(stderr.length > 0 ? { stderr } : {}),
  };
}

export async function executeAppValidation(
  context: ReadinessContext,
  appId: string,
  command: readonly string[],
): Promise<AppValidateResult> {
  const result = await context.runner(command, {
    ...context.runOptions,
    output: "capture",
  });
  const json = tryParseJson(result.stdout);
  if (result.exitCode === 0 && !json.parsed) {
    throw new Error("asc validate exited 0 without valid JSON output");
  }
  const stderr = redactSecretValues(result.stderr, context.secrets).trim();
  return {
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    appId,
    raw: json.value,
    ...(stderr.length > 0 ? { stderr } : {}),
  };
}

export async function executeAgreementsStatus(
  context: ReadinessContext,
  appleId: string,
  command: readonly string[],
): Promise<AgreementsStatusResult> {
  const result = await context.runner(command, {
    ...context.runOptions,
    output: "capture",
  });
  const json = tryParseJson(result.stdout);
  if (result.exitCode === 0 && !json.parsed) {
    throw new Error(
      "asc web agreements status exited 0 without valid JSON output",
    );
  }
  const parsed = json.parsed
    ? AgreementsStatusSchema.safeParse(json.value)
    : undefined;
  const pendingAgreementIds =
    parsed?.success === true ? (parsed.data.pendingAgreementIds ?? []) : [];
  const pending =
    parsed?.success === true && parsed.data.pending !== undefined
      ? parsed.data.pending
      : pendingAgreementIds.length > 0 || result.exitCode !== 0;
  const stderr = redactSecretValues(result.stderr, context.secrets).trim();
  return {
    ok: result.exitCode === 0 && !pending && pendingAgreementIds.length === 0,
    exitCode: result.exitCode,
    appleId,
    pending,
    pendingAgreementIds,
    raw: json.value,
    ...(stderr.length > 0 ? { stderr } : {}),
  };
}

export async function runReadinessChecks(config: {
  readonly context: ReadinessContext;
  readonly developerIdCommand: readonly string[];
  readonly appValidation?:
    | {
        readonly appId: string;
        readonly command: readonly string[];
      }
    | undefined;
  readonly agreements?:
    | {
        readonly appleId: string;
        readonly command: readonly string[];
      }
    | undefined;
}): Promise<{
  readonly ready: boolean;
  readonly developerIdCheck: DeveloperIdCheckResult;
  readonly appValidation?: AppValidateResult | undefined;
  readonly agreements?: AgreementsStatusResult | undefined;
}> {
  const developerIdCheck = await executeDeveloperIdCheck(
    config.context,
    config.developerIdCommand,
  );
  const appValidation =
    config.appValidation === undefined
      ? undefined
      : await executeAppValidation(
          config.context,
          config.appValidation.appId,
          config.appValidation.command,
        );
  const agreements =
    config.agreements === undefined
      ? undefined
      : await executeAgreementsStatus(
          config.context,
          config.agreements.appleId,
          config.agreements.command,
        );

  return {
    ready:
      developerIdCheck.ok &&
      (appValidation?.ok ?? true) &&
      (agreements?.ok ?? true),
    developerIdCheck,
    ...(appValidation === undefined ? {} : { appValidation }),
    ...(agreements === undefined ? {} : { agreements }),
  };
}
