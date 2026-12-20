import { expect, test, vi } from "vitest";
import { createOperatorTokenReviewer } from "./token-review.ts";

const operator = "system:serviceaccount:media:media-operator";
const verified = {
  authenticated: true,
  audiences: ["media-operator"],
  user: { username: operator },
};

const responseFor = (status: object) =>
  Response.json({ status }, { status: 201 });

test("reviews a Media token over verified TLS with the current projected credential", async () => {
  let projectedToken = "first-reviewer-token";
  const readCredential = (path: string) =>
    Promise.resolve(
      path.endsWith("/token") ? `${projectedToken}\n` : "cluster-ca",
    );
  const transport = vi.fn<
    NonNullable<Parameters<typeof createOperatorTokenReviewer>[0]>
  >(() => Promise.resolve(responseFor(verified)));
  const review = createOperatorTokenReviewer(transport, readCredential);

  await expect(review("caller-token")).resolves.toBe(operator);
  projectedToken = "rotated-reviewer-token";
  await expect(review("caller-token")).resolves.toBe(operator);

  const [url, options] = transport.mock.calls[1] ?? [];
  expect(url?.href).toBe(
    "https://kubernetes.default.svc/apis/authentication.k8s.io/v1/tokenreviews",
  );
  expect(options).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer rotated-reviewer-token" },
    tls: { ca: "cluster-ca", rejectUnauthorized: true },
  });
  if (typeof options?.body !== "string")
    throw new TypeError("Missing review body");
  expect(JSON.parse(options.body)).toEqual({
    apiVersion: "authentication.k8s.io/v1",
    kind: "TokenReview",
    spec: { token: "caller-token", audiences: ["media-operator"] },
  });
});

test.each([
  ["an unauthenticated token", { ...verified, authenticated: false }],
  ["an unknown or expired token", { error: "invalid bearer token" }],
  ["a default Kubernetes audience", { ...verified, audiences: [] }],
  ["a different audience", { ...verified, audiences: ["another-api"] }],
  [
    "a different service account",
    { ...verified, user: { username: "system:serviceaccount:media:default" } },
  ],
])("denies %s", async (_name, status) => {
  const review = createOperatorTokenReviewer(
    () => Promise.resolve(responseFor(status)),
    () => Promise.resolve("credential"),
  );
  await expect(review("caller-token")).resolves.toBeNull();
});

test.each([401, 403, 503])(
  "treats Kubernetes HTTP %s as unavailable and excludes upstream details",
  async (status) => {
    const review = createOperatorTokenReviewer(
      () => Promise.resolve(new Response("reviewer-token", { status })),
      () => Promise.resolve("reviewer-token"),
    );
    await expect(review("caller-token")).rejects.toMatchObject({
      code: "operator_auth_unavailable",
      message: "Media operator identity could not be verified",
      status: 503,
    });
  },
);
