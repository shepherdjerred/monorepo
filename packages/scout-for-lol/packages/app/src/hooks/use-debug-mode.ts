import { useQuery } from "@tanstack/react-query";
import { BACKEND_VERSION_QUERY_OPTIONS } from "#src/lib/build-info.ts";

/**
 * Whether the signed-in user has the server-side `debug` feature flag enabled.
 * Backed by GET /api/version (`canViewContractMismatch`), which evaluates
 * `isPolicyEnabled("debug", { user })` server-side and fails closed to false.
 */
export function useDebugMode(): boolean {
  const backend = useQuery(BACKEND_VERSION_QUERY_OPTIONS);
  return backend.data?.canViewContractMismatch === true;
}
