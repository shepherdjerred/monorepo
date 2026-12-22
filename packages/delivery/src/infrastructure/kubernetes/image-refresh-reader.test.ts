import { describe, expect, test } from "vitest";
import { isAuthoritativeKubernetesNotFound } from "./image-refresh-reader.ts";

describe("isAuthoritativeKubernetesNotFound", () => {
  test("accepts an authoritative Kubernetes batch/v1 Job NotFound Status for the requested name", () => {
    const body = JSON.stringify({
      kind: "Status",
      apiVersion: "v1",
      metadata: {},
      status: "Failure",
      message: 'jobs.batch "delivery-refresh-abc" not found',
      reason: "NotFound",
      details: {
        name: "delivery-refresh-abc",
        group: "batch",
        kind: "jobs",
      },
      code: 404,
    });
    expect(
      isAuthoritativeKubernetesNotFound(body, "job", "delivery-refresh-abc"),
    ).toBe(true);
    expect(
      isAuthoritativeKubernetesNotFound(body, "job", "delivery-refresh-other"),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(body, "pod", "delivery-refresh-abc"),
    ).toBe(false);
  });

  test("accepts an authoritative Kubernetes v1 Pod NotFound Status for the requested name", () => {
    const body = JSON.stringify({
      kind: "Status",
      apiVersion: "v1",
      metadata: {},
      status: "Failure",
      message: 'pods "delivery-refresh-abc-h9kq9" not found',
      reason: "NotFound",
      details: {
        name: "delivery-refresh-abc-h9kq9",
        kind: "pods",
      },
      code: 404,
    });
    expect(
      isAuthoritativeKubernetesNotFound(
        body,
        "pod",
        "delivery-refresh-abc-h9kq9",
      ),
    ).toBe(true);
    expect(
      isAuthoritativeKubernetesNotFound(
        body,
        "job",
        "delivery-refresh-abc-h9kq9",
      ),
    ).toBe(false);
  });

  test("rejects non-Status, proxy HTML, wrong group, or missing-details 404 bodies", () => {
    expect(
      isAuthoritativeKubernetesNotFound(
        "404 page not found",
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(
        JSON.stringify({
          kind: "Status",
          apiVersion: "v1",
          status: "Failure",
          reason: "NotFound",
          code: 404,
        }),
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(
        JSON.stringify({
          kind: "Status",
          apiVersion: "v1",
          status: "Failure",
          reason: "NotFound",
          details: { name: "delivery-refresh-abc", kind: "jobs" },
          code: 404,
        }),
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(
        JSON.stringify({
          kind: "Status",
          apiVersion: "v1",
          status: "Failure",
          reason: "Forbidden",
          details: {
            name: "delivery-refresh-abc",
            group: "batch",
            kind: "jobs",
          },
          code: 404,
        }),
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
  });
});
