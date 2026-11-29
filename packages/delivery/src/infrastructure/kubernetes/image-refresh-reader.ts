import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { DeliveryError } from "#domain/error.ts";

const NAMESPACE = "delivery-image-refresh-jobs";
const NAME = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;

/** Reads only named resources in the refresh namespace, using a projected read-only identity. */
export function createImageRefreshReader(directory: string) {
  async function get(
    namespace: string,
    name: string,
    type: "job" | "pod" | "logs",
  ) {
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
            if (response.statusCode !== 200) {
              response.resume();
              reject(new Error("Native read failed"));
              return;
            }
            const chunks: Uint8Array[] = [];
            let size = 0;
            response.on("data", (chunk: Uint8Array) => {
              size += chunk.length;
              if (size > (type === "logs" ? 16 * 1024 * 1024 : 1024 * 1024))
                child.destroy(new Error("Native response too large"));
              else chunks.push(chunk);
            });
            response.on("error", reject);
            response.on("end", () => {
              resolve(Buffer.concat(chunks).toString("utf8"));
            });
          },
        );
        const timer = setTimeout(
          () => child.destroy(new Error("Native read timed out")),
          5000,
        );
        child.on("close", () => {
          clearTimeout(timer);
        });
        child.on("error", reject);
        child.end();
      });
    } catch {
      throw new DeliveryError(
        "PAUSED",
        "Image refresh Kubernetes observation is unavailable",
      );
    }
  }
  return {
    readJob: async (namespace: string, name: string): Promise<unknown> =>
      JSON.parse(await get(namespace, name, "job")) as unknown,
    readPod: async (namespace: string, name: string): Promise<unknown> =>
      JSON.parse(await get(namespace, name, "pod")) as unknown,
    readBoundedLogs: (namespace: string, name: string) =>
      get(namespace, name, "logs"),
  };
}
