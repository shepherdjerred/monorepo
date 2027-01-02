import { afterEach, beforeEach, vi } from "vitest";
import type {
  FlagConfigSource,
  FlagSourceOptions,
} from "@shepherdjerred/feature-flags/config-source.ts";

/**
 * An injectable in-memory Flags source factory for config reader tests.
 * Replaces `vi.mock("@shepherdjerred/feature-flags/config-source.ts")` by
 * passing `source.create` directly into the config reader under test.
 */
export function useFakeFlagSource(namespace = "prod") {
  const get = vi.fn<FlagConfigSource["get"]>();
  const create = vi.fn((_options: FlagSourceOptions): FlagConfigSource => ({
    name: "flag",
    get,
  }));
  const source = { create, get };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("TEMPORAL_NAMESPACE", namespace);
    source.get.mockResolvedValue(undefined);
    source.create.mockImplementation(() => ({
      name: "flag",
      get: source.get,
    }));
  });
  afterEach(() => vi.unstubAllEnvs());
  return source;
}
