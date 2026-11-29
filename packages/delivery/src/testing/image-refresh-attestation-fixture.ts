export const imageRefreshAttestationFixture = {
  version: 1 as const,
  intentId: "c0c988d5-1111-4111-8111-111111111111",
  sourceRevision: "a".repeat(40),
  sourceCiUrl: "https://ci.example/repos/1/pipeline/100",
  sourcePipelineNumber: 100,
  runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`,
  catalogV2: false,
  originalArtifacts: [],
  targets: ["delivery", "tracker"],
  job: {
    namespace: "delivery-image-refresh-jobs" as const,
    name: "job",
    uid: "job-uid",
    specFingerprint: "c".repeat(64),
  },
  podUid: "pod-uid",
};
