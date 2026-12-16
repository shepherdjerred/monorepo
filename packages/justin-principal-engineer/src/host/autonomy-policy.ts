import { z } from "zod";
import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { loadConfig } from "#src/runtime/config.ts";
import type { TrackerIssue } from "#src/domain/schemas.ts";
import type { RuntimePaths } from "#src/runtime/paths.ts";

const DEFAULT_FLAGS_URL = "https://flags.tailnet-1a49.ts.net";
const DEFAULT_FLAGS_DEPLOYMENT = "justin/prod";

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

/**
 * Live CLI and LaunchAgent runs read `justin/prod` from the tailnet Flags
 * service unless an explicit override (such as `FEATURE_FLAGS_MODE=disabled`
 * in unit tests) is supplied.
 */
export function justinFeatureFlagEnvironment(
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Record<string, string | undefined> {
  return {
    ...environment,
    FEATURE_FLAGS_MODE: nonEmpty(environment["FEATURE_FLAGS_MODE"]) ?? "flags",
    FLAGS_URL: nonEmpty(environment["FLAGS_URL"]) ?? DEFAULT_FLAGS_URL,
    FLAGS_DEPLOYMENT:
      nonEmpty(environment["FLAGS_DEPLOYMENT"]) ?? DEFAULT_FLAGS_DEPLOYMENT,
    FLAGS_TRANSPORT: nonEmpty(environment["FLAGS_TRANSPORT"]) ?? "trpc",
  };
}

/** Host-only policy: the coding container never loads the flag client. */
export async function autonomyEnabled(
  issue: TrackerIssue,
  paths: RuntimePaths,
): Promise<boolean> {
  const config = await loadConfig(paths);
  const targetingKey = `${config.repository.slug}:${issue.identifier}`;
  const resolver = defineConfig({
    definition: {
      autonomousDevexEnabled: {
        schema: z.boolean(),
        sources: ["flag", "file"],
        default: false,
        targeted: true,
        names: { flag: "justin_autonomous_devex_enabled" },
      },
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey,
        kinds: { autonomousDevexEnabled: "boolean" },
        attributes: { issue: issue.identifier, team: issue.team?.key ?? "" },
      }),
      file: {
        name: "file",
        get: () =>
          Promise.resolve({
            value: config.autonomy.enabledIssueIdentifiers.includes(
              issue.identifier,
            ),
          }),
      },
    },
    hooks: {
      onSourceError: (_key, source, message) => {
        console.error(`Autonomy policy source ${source} failed: ${message}`);
      },
    },
  });
  return await resolver.value("autonomousDevexEnabled", { targetingKey });
}
