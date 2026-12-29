import { isTRPCClientError } from "@trpc/client";

function extractTrpcErrorCode(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const code: unknown = Reflect.get(data, "code");
  return typeof code === "string" && code.length > 0 ? code : undefined;
}

export function formatFatalError(error: unknown): string {
  if (isTRPCClientError(error)) {
    const data: unknown = error.data;
    const code = extractTrpcErrorCode(data);
    return code === undefined
      ? `Error: ${error.message}`
      : `Error [${code}]: ${error.message}`;
  }
  if (error instanceof Error) {
    return `Error: ${error.message}`;
  }
  return `Error: ${String(error)}`;
}

export function reportFatalError(
  error: unknown,
  options?: {
    readonly debug?: boolean | undefined;
    readonly log?: ((...args: unknown[]) => void) | undefined;
  },
): void {
  const log = options?.log ?? console.error;
  if (options?.debug === true) {
    log("Fatal error:", error);
    return;
  }
  log(formatFatalError(error));
}
