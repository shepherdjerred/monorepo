import { z } from "zod";
import { TailscaleIngressIdentityError } from "./tailscale-ingress-error.ts";

export type KubernetesReader = (path: string) => Promise<unknown>;

export type ProjectedKubernetesFetch = (
  input: URL,
  init: RequestInit & { readonly tls?: { readonly ca: string } },
) => Promise<Response>;

export type ProjectedKubernetesReaderOptions = {
  readonly directory: string;
  readonly service: string;
  readonly bound?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: ProjectedKubernetesFetch | undefined;
};

const DEFAULT_RESPONSE_BYTE_CAP = 1024 * 1024;
const DEFAULT_KUBE_TIMEOUT_MS = 5000;
const VERIFICATION_UNAVAILABLE_MESSAGE =
  "private ingress identity verification unavailable";
const CodedErrorSchema = z.object({ code: z.string() });

async function readBoundedText(
  response: Response,
  bound: number,
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > bound) {
    throw new Error("RESPONSE_TOO_LARGE");
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      const chunk: unknown = step.value;
      if (!(chunk instanceof Uint8Array)) {
        await reader.cancel();
        throw new Error("INVALID_RESPONSE_CHUNK");
      }
      total += chunk.byteLength;
      if (total > bound) {
        await reader.cancel();
        throw new Error("RESPONSE_TOO_LARGE");
      }
      parts.push(decoder.decode(chunk, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join("");
  } finally {
    reader.releaseLock();
  }
}

/**
 * Lazy projected, read-only Kubernetes API reader. Health, probe, and machine
 * bearer requests never load Kubernetes credentials.
 */
export function createProjectedKubernetesReader(
  options: ProjectedKubernetesReaderOptions,
): KubernetesReader {
  const bound = options.bound ?? DEFAULT_RESPONSE_BYTE_CAP;
  const timeoutMs = options.timeoutMs ?? DEFAULT_KUBE_TIMEOUT_MS;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return async (path) => {
    try {
      const [token, ca] = await Promise.all([
        Bun.file(`${options.directory}/token`).text(),
        Bun.file(`${options.directory}/ca.crt`).text(),
      ]);
      const response = await fetchImpl(
        new URL(path, "https://kubernetes.default.svc"),
        {
          headers: { authorization: `Bearer ${token.trim()}` },
          tls: { ca },
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      if (response.status !== 200) {
        throw new Error(`KUBE_HTTP_${String(response.status)}`);
      }
      const rawText = await readBoundedText(response, bound);
      return JSON.parse(rawText) as unknown;
    } catch (error) {
      const coded = CodedErrorSchema.safeParse(error);
      console.error(
        JSON.stringify({
          message: `${options.service}_kubernetes_read_failed`,
          service: options.service,
          path: path.split("?", 1)[0] ?? path,
          errorType: error instanceof Error ? error.name : typeof error,
          ...(coded.success ? { code: coded.data.code } : {}),
        }),
      );
      throw new TailscaleIngressIdentityError(
        VERIFICATION_UNAVAILABLE_MESSAGE,
        "verification_unavailable",
        { cause: error },
      );
    }
  };
}
