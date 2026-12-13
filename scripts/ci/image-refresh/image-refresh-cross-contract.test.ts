import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import catalog from "@shepherdjerred/ops-model/catalog-document.json" with { type: "json" };
import targetDocument from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };
import imageRegistry from "@shepherdjerred/version-catalog/image-registry.json" with { type: "json" };
import opsManifest from "../../../packages/ops-model/package.json" with { type: "json" };
import versionManifest from "../../../packages/version-catalog/package.json" with { type: "json" };
import {
  createImageRefreshSourcePolicy,
  IMAGE_REFRESH_POLICY_IMPLEMENTATIONS,
} from "../../../packages/delivery/src/infrastructure/image-refresh/image-refresh-source-policy.ts";
import { createImageRefreshFreeze } from "../../../packages/delivery/src/infrastructure/image-refresh/image-refresh-freeze.ts";
import { signImageRefreshAttestation } from "../../../packages/delivery/src/shared/image-refresh/image-refresh-attestation.ts";
import { verifyFrozenIntent } from "../../../ci/ci-image/image-refresh-verifier.mjs";
import { runProtectedImageRefresh } from "./protected-image-refresh.ts";

test.each([
  { serviceId: "delivery", targets: ["delivery"] },
  {
    serviceId: "velero-plugin",
    targets: ["velero-plugin"],
  },
])(
  "frozen $serviceId subset survives signing, bootstrap verification, and runner target check",
  async ({ serviceId: requestedServiceId, targets }) => {
    const id = "c0c988d5-1111-4111-8111-111111111111";
    const sourceRevision = "a".repeat(40);
    const sourceCiUrl = "https://ci.example/repos/1/pipeline/42";
    const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`;
    const policy = createImageRefreshSourcePolicy({
      githubToken: "fixture",
      fetch: async (input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const implementation = IMAGE_REFRESH_POLICY_IMPLEMENTATIONS.find(
          ([path]) => new URL(url).pathname.endsWith(`/contents/${path}`),
        );
        if (implementation !== undefined)
          return new Response(
            await readFile(
              new URL(import.meta.resolve(implementation[1])),
              "utf8",
            ),
          );
        return Response.json(
          url.includes("image-targets.json")
            ? targetDocument
            : url.includes("image-registry.json")
              ? imageRegistry
              : url.includes("ops-model/package.json")
                ? opsManifest
                : url.includes("version-catalog/package.json")
                  ? versionManifest
                  : catalog,
        );
      },
    });
    const delivery = {
      latestQualifiedArtifact: async ({
        serviceId,
        component,
      }: {
        serviceId: string;
        component: string;
      }) => {
        const name = component.slice("image:".length);
        return {
          id: `artifact-${name}`,
          component,
          serviceId,
          kind: "image",
          uri: `docker.io/shepherdjerred/${name}`,
          digest: `sha256:${"c".repeat(64)}`,
          runtimeDigests: [],
          requires: {},
          version: "1",
          origin: { kind: "first-party" },
          buildId: "build",
          sourceRevision,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
    };
    const frozen = await createImageRefreshFreeze({
      sourceArtifact: delivery.latestQualifiedArtifact,
      repositoryId: 1,
      ciOrigin: "https://ci.example",
      approvedRunnerImage: runnerImage,
      verifiedSourcePolicy: policy,
      verifySource: () => Promise.resolve(),
    })({
      requestId: id,
      sourceRevision,
      sourceCiUrl,
      serviceId: requestedServiceId,
    });
    const keys = generateKeyPairSync("ed25519");
    const signed = signImageRefreshAttestation(
      {
        version: 1,
        intentId: id,
        sourceRevision,
        sourceCiUrl,
        ...frozen,
        job: {
          namespace: "delivery-image-refresh-jobs",
          name: "job",
          uid: "uid",
          specFingerprint: "d".repeat(64),
        },
        podUid: "pod-uid",
      },
      keys.privateKey,
    );
    const input = verifyFrozenIntent(
      signed,
      keys.publicKey.export({ type: "spki", format: "pem" }),
      { intentId: id, podUid: "pod-uid" },
    );
    let builtTargets: readonly string[] = [];
    let scanned: Readonly<Record<string, string>> = {};
    const result = await runProtectedImageRefresh(input, {
      executor: async (command) => ({
        exitCode: 0,
        stdout: command[0] === "git" ? sourceRevision : "contract-hash",
        stderr: "",
      }),
      prepareBuilder: () => Promise.resolve(),
      smoke: () => Promise.resolve(),
      scan: async (digests) => {
        scanned = digests;
        return [];
      },
      push: async (options, dependencies) => {
        builtTargets = options.targets;
        await dependencies?.writeDeliveryMetadata?.(
          {},
          frozen.originalArtifacts,
        );
      },
    });
    expect(builtTargets).toEqual(frozen.targets);
    expect(result.targets).toEqual(frozen.targets);
    expect(Object.keys(scanned).toSorted()).toEqual(
      frozen.targets.map((target) => `shepherdjerred/${target}`).toSorted(),
    );
    expect(frozen.targets).toEqual(targets);
  },
);
