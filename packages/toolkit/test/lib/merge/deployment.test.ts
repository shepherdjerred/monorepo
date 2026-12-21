import { expect, test } from "vitest";
import { productionDeployment } from "#lib/merge/deployment.ts";
import { CI_BASE, CI_HEAD } from "#test/lib/ci/fixtures.ts";

const service = "example";
const source = { service, tip: CI_HEAD, mergedAt: "2026-01-01T00:00:00Z" };
const component = {
  serviceId: service,
  sourceRevision: CI_HEAD,
  component: "image",
};
const version = {
  id: "version",
  serviceId: service,
  components: { image: component },
};
const deployment = {
  id: "deployment",
  versionSetRevisionId: version.id,
  serviceId: service,
  environmentId: "example/prod",
  kind: "deploy",
  status: "succeeded",
  createdAt: "2026-01-01T00:01:00Z",
  finishedAt: "2026-01-01T00:04:00Z",
};
test("joins the earliest successful production deployment to the complete matching artifact set", () => {
  const later = {
    ...deployment,
    id: "second",
    finishedAt: "2026-01-01T00:12:00Z",
  };
  expect(productionDeployment(source, [version], [later, deployment])).toEqual({
    serviceId: service,
    sourceRevision: CI_HEAD,
    environmentId: "example/prod",
    versionSetRevisionId: version.id,
    deploymentId: deployment.id,
    mergedAt: source.mergedAt,
    finishedAt: deployment.finishedAt,
  });
});
test("a new image plus a reused chart can only prove timing for that image", () => {
  const mixed = {
    ...version,
    components: {
      "image:agents": { ...component, component: "image:agents" },
      "chart:agents": {
        ...component,
        component: "chart:agents",
        sourceRevision: CI_BASE,
      },
    },
  };
  const read = (key?: string) =>
    productionDeployment({ ...source, component: key }, [mixed], [deployment]);
  expect(read()).toBeNull();
  expect(read("chart:agents")).toBeNull();
  expect(read("missing")).toBeNull();
  expect(read("image:agents")).toMatchObject({
    component: "image:agents",
    sourceRevision: CI_HEAD,
    deploymentId: deployment.id,
  });
});
test("older reused parts, partial sets or wrong services cannot prove delivery", () => {
  for (const candidate of [
    { ...version, serviceId: "other" },
    { ...version, id: "wrong-id" },
    { ...version, components: {} },
    { ...version, components: { image: { ...component, serviceId: "other" } } },
    {
      ...version,
      components: { image: { ...component, sourceRevision: CI_BASE } },
    },
    {
      ...version,
      components: {
        ...version.components,
        worker: { ...component, sourceRevision: CI_BASE },
      },
    },
  ]) {
    expect(productionDeployment(source, [candidate], [deployment])).toBeNull();
  }
});
test("never uses failed, partial, staged, rolled-back or pre-merge evidence", () => {
  for (const changed of [
    { status: "failed" },
    { status: "running" },
    { finishedAt: null },
    { environmentId: "example/beta" },
    { serviceId: "other" },
    { kind: "rollback" },
    { createdAt: "2025-12-31T23:59:40Z" },
    { finishedAt: "2026-01-01T00:00:01Z" },
  ]) {
    expect(
      productionDeployment(source, [version], [{ ...deployment, ...changed }]),
    ).toBeNull();
  }
});
