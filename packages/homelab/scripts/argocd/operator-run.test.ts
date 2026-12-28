import { expect, test } from "vitest";
import { operatorInvocation } from "./operator-run.ts";

const env = {
  ARGOCD_OPERATOR_RUN_TOKEN: "fake-operator",
  ARGOCD_AUTH_TOKEN: "fake-workstation",
  ARGOCD_OPTS: "--auth-token fake-workstation",
  ARGOCD_TOKEN: "fake-platform",
  OP_SERVICE_ACCOUNT_TOKEN: "fake-service-account",
};

test("operator credential is injected only under the native CLI variable", () => {
  const result = operatorInvocation(
    ["set-revision", "cluster-admission", "2.0.0-123"],
    env,
  );
  expect(result.argv).toEqual([
    "argocd",
    "app",
    "set",
    "cluster-admission",
    "--revision",
    "2.0.0-123",
    "--grpc-web",
  ]);
  expect(result.env).toEqual({
    ARGOCD_AUTH_TOKEN: "fake-operator",
    ARGOCD_SERVER: "argocd.tailnet-1a49.ts.net",
  });
});

test("preflight and managed sync receive the exact revision and request", () => {
  const requestId = "eca63fa8-6231-4478-887c-05f24dd5c438";
  const preflight = operatorInvocation(
    ["assert-apply-safe", "temporal-workers", "2.0.0-123"],
    env,
  );
  expect(preflight.argv.slice(2)).toEqual([
    "assert-apply-safe",
    "temporal-workers",
    "--revision",
    "2.0.0-123",
  ]);
  const result = operatorInvocation(
    ["sync-managed", "temporal-workers", "2.0.0-123", requestId],
    env,
  );
  expect(result.argv.slice(2)).toEqual([
    "sync-managed",
    "temporal-workers",
    "--revision",
    "2.0.0-123",
    "--request-id",
    requestId,
  ]);
  expect(result.env).toEqual({ ARGOCD_TOKEN: "fake-operator" });
});

test("refuses arbitrary commands, flags, missing identity and missing request id", () => {
  expect(() => operatorInvocation(["sync", "app", "revision"], env)).toThrow();
  expect(() =>
    operatorInvocation(["set-revision", "--bad", "revision"], env),
  ).toThrow();
  expect(() =>
    operatorInvocation(["sync-managed", "app", "revision"], env),
  ).toThrow();
  expect(() =>
    operatorInvocation(["assert-apply-safe", "app", "revision"], {}),
  ).toThrow("ARGOCD_OPERATOR_RUN_TOKEN");
});
