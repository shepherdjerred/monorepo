import { trpcHttpResponse } from "@shepherdjerred/ops-clients/http.ts";
import { EXPERIMENTS_API_PATH } from "@shepherdjerred/experiments/contract";
import type { AppRouter } from "@shepherdjerred/experiments/trpc-contract";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";
import { optionalEnv } from "#lib/config.ts";
import { resolveCredentialValues } from "#lib/credentials.ts";

const MACHINE_TOKEN = "EXPERIMENTS_MACHINE_TOKEN";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type ExperimentsClient = ReturnType<typeof createExperimentsClient>;

function createExperimentsClient(origin: string, token: string) {
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpLink({
        url: `${origin}${EXPERIMENTS_API_PATH}/trpc`,
        headers: () => ({ authorization: `Bearer ${token}` }),
        // The token must never follow a redirect; the body is read through
        // `json()`/`text()` only, so the response stream is never held.
        fetch: async (target: string | URL | Request, init) => {
          const response = await fetch(target, {
            ...init,
            redirect: "error",
            signal: AbortSignal.timeout(15_000),
          });
          return trpcHttpResponse(response);
        },
      }),
    ],
  });
}

export type ExperimentsCall = {
  /** Echoed in the retry hint of a failed write. */
  readonly requestId?: string;
};

function experimentsOrigin(override: string | undefined): string {
  const parsed = URL.parse(
    override ?? optionalEnv("EXPERIMENTS_URL") ?? APP_HOSTS.experiments,
  );
  if (
    parsed === null ||
    !(
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && LOOPBACK.has(parsed.hostname))
    ) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      "Experiments URL must be an HTTPS origin or an HTTP loopback origin without embedded credentials.",
    );
  }
  return parsed.origin;
}

async function machineToken(origin: string): Promise<string> {
  const configuredToken = optionalEnv(MACHINE_TOKEN);
  if (configuredToken !== undefined) return configuredToken;
  if (origin !== APP_HOSTS.experiments) {
    throw new Error(`Set ${MACHINE_TOKEN} for the custom Experiments origin.`);
  }
  const credentials = await resolveCredentialValues([MACHINE_TOKEN]);
  const token = credentials[MACHINE_TOKEN];
  if (token === undefined || token.length === 0) {
    throw new Error(`The credential broker returned no ${MACHINE_TOKEN}.`);
  }
  return token;
}

const HttpStatusSchema = z.object({ httpStatus: z.number() });
const ResponseStatusSchema = z.object({
  response: z.object({ status: z.number() }),
});

function apiError(
  error: {
    readonly message: string;
    readonly data?: unknown;
    readonly meta?: unknown;
  },
  token: string,
  retry: string,
): Error {
  const data: unknown = error.data;
  const status = HttpStatusSchema.safeParse(data).data?.httpStatus;
  if (status !== undefined) {
    const message = error.message.replaceAll(token, "[redacted]").slice(0, 240);
    return new Error(
      `Experiments API request failed (${String(status)}). ${message}${status >= 500 ? retry : ""}`,
    );
  }
  const answered = ResponseStatusSchema.safeParse(error.meta).data;
  return new Error(
    `Experiments API request failed (${String(answered?.response.status ?? 502)}). Unexpected response from the Experiments service${retry}`,
  );
}

/**
 * Runs `operation` against the Experiments API through its typed tRPC client,
 * with the brokered machine token. A refusal reads as
 * `Experiments API request failed (<status>). <message>`; a write that may
 * have landed says how to retry it.
 */
export async function callExperiments<T>(
  override: string | undefined,
  { requestId }: ExperimentsCall,
  operation: (client: ExperimentsClient) => Promise<T>,
): Promise<T> {
  const origin = experimentsOrigin(override);
  const token = await machineToken(origin);
  const retry =
    requestId === undefined
      ? ""
      : ` Retry the same write with --request-id ${requestId}.`;
  const client = createExperimentsClient(origin, token);
  try {
    return await operation(client);
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    // A failure with no tRPC answer behind it is a transport failure.
    if (error.data === undefined && error.meta === undefined) {
      throw new Error(
        `Could not reach the Experiments service at ${origin}.${retry}`,
        { cause: error },
      );
    }
    throw apiError(error, token, retry);
  }
}
