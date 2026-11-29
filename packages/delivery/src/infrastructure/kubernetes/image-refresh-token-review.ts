import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { DeliveryError } from "#domain/error.ts";

/** Independent TokenReview. The submitted bearer and Kubernetes credentials are never logged. */
export async function reviewImageRefreshToken(
  directory: string,
  token: string,
  audience: string,
): Promise<unknown> {
  if (token.length === 0 || token.length > 16_384)
    throw new DeliveryError("FORBIDDEN", "Invalid projected Job token");
  let serviceToken: string;
  let ca: string;
  try {
    [serviceToken, ca] = await Promise.all([
      readFile(`${directory}/token`, "utf8"),
      readFile(`${directory}/ca.crt`, "utf8"),
    ]);
  } catch {
    throw new DeliveryError(
      "PAUSED",
      "Image refresh Kubernetes identity is unavailable",
    );
  }
  const body = JSON.stringify({
    apiVersion: "authentication.k8s.io/v1",
    kind: "TokenReview",
    spec: { token, audiences: [audience] },
  });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const child = request(
        new URL(
          "/apis/authentication.k8s.io/v1/tokenreviews",
          "https://kubernetes.default.svc",
        ),
        {
          method: "POST",
          ca,
          headers: {
            Authorization: `Bearer ${serviceToken.trim()}`,
            "Content-Type": "application/json",
          },
        },
        (response) => {
          if (response.statusCode !== 201) {
            response.resume();
            reject(new Error("TokenReview was refused"));
            return;
          }
          const chunks: Uint8Array[] = [];
          let size = 0;
          response.on("data", (chunk: Uint8Array) => {
            size += chunk.length;
            if (size > 65_536)
              child.destroy(new Error("TokenReview response is too large"));
            else chunks.push(chunk);
          });
          response.on("error", reject);
          response.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
              reject(new Error("TokenReview returned invalid JSON"));
            }
          });
        },
      );
      const timer = setTimeout(
        () => child.destroy(new Error("TokenReview timed out")),
        5000,
      );
      child.on("close", () => {
        clearTimeout(timer);
      });
      child.on("error", reject);
      child.end(body);
    });
  } catch {
    throw new DeliveryError(
      "PAUSED",
      "Independent image refresh TokenReview is unavailable",
    );
  }
}
