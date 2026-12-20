import { readFile } from "node:fs/promises";
import { z } from "zod";
import { MediaError } from "#application/errors.ts";
import { boundedBytes } from "#integrations/http.ts";

const directory = "/var/run/media-token-review";
const reviewUrl = new URL(
  "https://kubernetes.default.svc/apis/authentication.k8s.io/v1/tokenreviews",
);
const audience = "media-operator";
const operator = `system:serviceaccount:media:${audience}`;
const ReviewSchema = z.object({
  status: z.object({
    authenticated: z.boolean().optional(),
    audiences: z.array(z.string()).optional(),
    user: z.object({ username: z.string().optional() }).optional(),
    error: z.string().optional(),
  }),
});

type ReviewTransport = (
  url: URL,
  options: RequestInit & { tls: { ca: string; rejectUnauthorized: true } },
) => Promise<Response>;
type ReadCredential = (path: string, encoding: "utf8") => Promise<string>;

/** Read the projected credential on each request so kubelet rotation takes effect. */
export function createOperatorTokenReviewer(
  transport: ReviewTransport = fetch,
  readCredential: ReadCredential = readFile,
): (token: string) => Promise<string | null> {
  return async (token) => {
    if (token.length === 0 || token.length > 16_384) return null;
    try {
      const [serviceToken, ca] = await Promise.all([
        readCredential(`${directory}/token`, "utf8"),
        readCredential(`${directory}/ca.crt`, "utf8"),
      ]);
      const response = await transport(reviewUrl, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        tls: { ca, rejectUnauthorized: true },
        headers: {
          Authorization: `Bearer ${serviceToken.trim()}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: "authentication.k8s.io/v1",
          kind: "TokenReview",
          spec: { token, audiences: [audience] },
        }),
      });
      if (response.status !== 201) {
        await response.body?.cancel();
        throw new Error("TokenReview request failed");
      }
      const bytes = await boundedBytes(response, 65_536, "TokenReview");
      const { status } = ReviewSchema.parse(
        JSON.parse(new TextDecoder().decode(bytes)),
      );
      if (
        status.authenticated !== true ||
        (status.error !== undefined && status.error !== "") ||
        status.audiences?.includes(audience) !== true ||
        status.user?.username !== operator
      ) {
        return null;
      }
      return operator;
    } catch {
      // Kubernetes or transport errors can include credentials and must not escape.
      throw new MediaError(
        "operator_auth_unavailable",
        "Media operator identity could not be verified",
        503,
      );
    }
  };
}
