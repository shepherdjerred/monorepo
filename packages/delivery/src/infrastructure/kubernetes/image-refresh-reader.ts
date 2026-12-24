import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import {
  KubernetesStatusError,
  KubernetesUnavailableError,
} from "./projected-identity.ts";
import {
  isKubernetesUnavailable,
  reportFailedRead,
} from "./projected-reader.ts";

const NAMESPACE = "delivery-image-refresh-jobs";
const NAME = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const NOT_FOUND_BOUND = 64 * 1024;

const KubernetesNotFoundStatusSchema = z.object({
  apiVersion: z.literal("v1"),
  kind: z.literal("Status"),
  status: z.literal("Failure"),
  reason: z.literal("NotFound"),
  code: z.literal(404),
  details: z.object({
    name: z.string(),
    kind: z.string(),
    group: z.string().optional(),
  }),
});

class ImageRefreshResourceNotFound extends Error {
  override readonly name = "ImageRefreshResourceNotFound";
}

export type ObservedKubernetesResource =
  | { found: true; value: unknown }
  | { found: false };

/** Accept absence only when Kubernetes itself returns a matching v1 Status NotFound for that resource. */
export function isAuthoritativeKubernetesNotFound(
  body: string,
  type: "job" | "pod",
  name: string,
): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const result = KubernetesNotFoundStatusSchema.safeParse(parsed);
  if (!result.success) return false;
  const { details } = result.data;
  if (details.name !== name) return false;
  return type === "job"
    ? details.kind === "jobs" && details.group === "batch"
    : details.kind === "pods" &&
        (details.group === undefined || details.group === "");
}

function collectBounded(
  response: NodeJS.ReadableStream,
  options: {
    limit: number;
    onTooLarge: (error: Error) => void;
    onDone: (body: string) => void;
    onError: (error: Error) => void;
  },
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  response.on("data", (chunk: Uint8Array) => {
    size += chunk.length;
    if (size > options.limit)
      options.onTooLarge(new Error("Native response too large"));
    else chunks.push(chunk);
  });
  response.on("error", options.onError);
  response.on("end", () => {
    options.onDone(Buffer.concat(chunks).toString("utf8"));
  });
}

/**
 * Reads only named resources in the refresh namespace, using a projected
 * read-only identity. A Kubernetes API that does not answer is UNAVAILABLE,
 * which a caller may retry; every other failed read pauses the refresh.
 */
export function createImageRefreshReader(directory: string) {
  async function get(
    namespace: string,
    name: string,
    type: "job" | "pod" | "logs",
    allowNotFound = false,
  ): Promise<string | null> {
    if (namespace !== NAMESPACE || !NAME.test(name) || name.length > 253)
      throw new DeliveryError(
        "INVALID",
        "Invalid image refresh Kubernetes identity",
      );
    let token: string;
    let ca: string;
    try {
      [token, ca] = await Promise.all([
        readFile(`${directory}/token`, "utf8"),
        readFile(`${directory}/ca.crt`, "utf8"),
      ]);
    } catch {
      throw new DeliveryError(
        "PAUSED",
        "Image refresh Kubernetes identity is unavailable",
      );
    }
    const path =
      type === "job"
        ? `/apis/batch/v1/namespaces/${namespace}/jobs/${name}`
        : `/api/v1/namespaces/${namespace}/pods/${name}${type === "logs" ? "/log?container=stage" : ""}`;
    try {
      return await new Promise<string>((resolve, reject) => {
        const child = request(
          new URL(path, "https://kubernetes.default.svc"),
          { ca, headers: { Authorization: `Bearer ${token.trim()}` } },
          (response) => {
            if (
              allowNotFound &&
              type !== "logs" &&
              response.statusCode === 404
            ) {
              collectBounded(response, {
                limit: NOT_FOUND_BOUND,
                onTooLarge: (error) => {
                  child.destroy(error);
                },
                onDone: (body) => {
                  reject(
                    isAuthoritativeKubernetesNotFound(body, type, name)
                      ? new ImageRefreshResourceNotFound()
                      : new Error("Native read failed"),
                  );
                },
                onError: reject,
              });
              return;
            }
            if (response.statusCode !== 200) {
              response.resume();
              const status = response.statusCode ?? 0;
              reject(
                status === 429 || status >= 500
                  ? new KubernetesUnavailableError(
                      `Native read answered HTTP ${String(status)}`,
                    )
                  : new KubernetesStatusError(status),
              );
              return;
            }
            const limit = type === "logs" ? 16 * 1024 * 1024 : 1024 * 1024;
            collectBounded(response, {
              limit,
              onTooLarge: (error) => {
                child.destroy(error);
              },
              onDone: resolve,
              onError: reject,
            });
          },
        );
        const timer = setTimeout(() => {
          child.destroy(
            new KubernetesUnavailableError("Native read timed out"),
          );
        }, 5000);
        child.on("close", () => {
          clearTimeout(timer);
        });
        child.on("error", reject);
        child.end();
      });
    } catch (error) {
      if (allowNotFound && error instanceof ImageRefreshResourceNotFound)
        return null;
      reportFailedRead("image-refresh", path, error);
      if (isKubernetesUnavailable(error))
        throw new DeliveryError(
          "UNAVAILABLE",
          "The Kubernetes API did not answer the image refresh read; retry once it serves",
        );
      throw new DeliveryError(
        "PAUSED",
        "Image refresh Kubernetes observation is unavailable",
      );
    }
  }
  async function readStrict(
    namespace: string,
    name: string,
    type: "job" | "pod",
  ): Promise<unknown> {
    const body = await get(namespace, name, type, false);
    if (body === null)
      throw new DeliveryError(
        "PAUSED",
        "Image refresh Kubernetes observation is unavailable",
      );
    return JSON.parse(body) as unknown;
  }
  async function readOrAbsent(
    namespace: string,
    name: string,
    type: "job" | "pod",
  ): Promise<ObservedKubernetesResource> {
    const body = await get(namespace, name, type, true);
    return body === null
      ? { found: false }
      : { found: true, value: JSON.parse(body) as unknown };
  }
  return {
    readJob: (namespace: string, name: string): Promise<unknown> =>
      readStrict(namespace, name, "job"),
    readPod: (namespace: string, name: string): Promise<unknown> =>
      readStrict(namespace, name, "pod"),
    readJobOrAbsent: (
      namespace: string,
      name: string,
    ): Promise<ObservedKubernetesResource> =>
      readOrAbsent(namespace, name, "job"),
    readPodOrAbsent: (
      namespace: string,
      name: string,
    ): Promise<ObservedKubernetesResource> =>
      readOrAbsent(namespace, name, "pod"),
    readBoundedLogs: async (
      namespace: string,
      name: string,
    ): Promise<string> => {
      const body = await get(namespace, name, "logs", false);
      if (body === null)
        throw new DeliveryError(
          "PAUSED",
          "Image refresh Kubernetes observation is unavailable",
        );
      return body;
    },
  };
}
