/**
 * Compatibility facade for the repository-owned AsusWRT provider; delegates to
 * the generalized multi-provider mirror builder in `./local-providers.ts`.
 */
import type { ProviderPin } from "./provider-versions.ts";
import {
  localProviderPin,
  localProvidersInstallationConfig,
  pinnedGoVersion as localPinnedGoVersion,
  prepareLocalProviders,
  prependGoPath as localPrependGoPath,
  resolveGoToolchainEnv as resolveLocalGoToolchainEnv,
} from "./local-providers.ts";

export async function pinnedGoVersion(miseTomlPath?: string): Promise<string> {
  return localPinnedGoVersion(miseTomlPath);
}

export function prependGoPath(
  env: Record<string, string>,
  goBinDir: string,
): void {
  localPrependGoPath(env, goBinDir);
}

export const ASUSWRT_PROVIDER_SOURCE = "shepherdjerred/asuswrt";

export async function asuswrtProviderPin(): Promise<ProviderPin> {
  return localProviderPin(ASUSWRT_PROVIDER_SOURCE);
}

export async function resolveGoToolchainEnv(
  env: Record<string, string>,
  options?: { repoRoot?: string; expectedGoVersion?: string },
): Promise<Record<string, string>> {
  return resolveLocalGoToolchainEnv(env, {
    ...options,
    providerLabel: "AsusWRT",
  });
}

export function asuswrtProviderInstallationConfig(
  mirrorRoot: string,
  address: string,
): string {
  return localProvidersInstallationConfig(mirrorRoot, [address]);
}

export async function prepareAsuswrtProvider(
  env: Record<string, string>,
): Promise<string> {
  return prepareLocalProviders(env, { sources: [ASUSWRT_PROVIDER_SOURCE] });
}
