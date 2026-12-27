import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "domain-purity",
      comment:
        "Policy decisions have no storage, network, or filesystem effects.",
      from: "domain",
      to: [
        "automation",
        "application",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "client",
      ],
    },
    {
      name: "application-ports",
      comment:
        "Application services depend on ports, never concrete transports.",
      from: "application",
      to: [
        "automation",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "client",
      ],
    },
    {
      name: "browser-boundary",
      comment:
        "Browser code consumes public contracts, never privileged modules or the development fixture API.",
      from: "client",
      to: [
        "automation",
        "application",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "testing/fixture-api",
      ],
    },
    {
      name: "shared-contracts",
      comment:
        "Contracts are read by the browser, the server and Temporal, so they carry no privileged code.",
      from: "shared",
      to: [
        "automation",
        "application",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "client",
      ],
    },
  ],
  owners: [
    {
      name: "testing-is-for-tests",
      comment:
        "Fixtures and fakes under testing/ must never reach product code. Only tests and the test-support files named here may import them. A name without its `.test-support` or `.test-fixture` suffix is that file: a path here cannot hold a dot.",
      module: "testing",
      allowedFrom: [
        "automation/files/fixtures/test-harness",
        "automation/files/plex-binding/elapsed-publication",
        "automation/files/plex-binding/upgrade-cleanup",
        "automation/files/test-support",
        "automation/native-subtitles/test-fixture",
        "automation/notifications/health-fixture",
        "automation/notifications/owner-notice-fixture",
        "automation/plex-events/test-support",
        "automation/publication-proof/test-fixture",
        "automation/publication-proof/verified",
        "automation/reconciliation/coverage-following/test-fixture",
        "automation/retention/fixtures/elapsed",
        "automation/retention/fixtures/plex",
        "automation/retention/lifecycle",
        "automation/subtitles/target-fixture",
        "infrastructure/editions/command-test-support",
        "infrastructure/library/views/library-test-support",
        "infrastructure/publication-proof/test-support",
        "infrastructure/request-interest/completion/playback-fixture",
        "infrastructure/request-interest/completion/test-fixture",
        "infrastructure/request-interest/quarantine-release-test-fixture",
        "infrastructure/visibility/plex",
        "infrastructure/visibility/test-fixture",
        "infrastructure/visibility/tv",
        "server/media/command-http-fixture",
        "server/media/edition-replay",
        "server/media/identity-http",
        "server/media/visibility-http",
        "server/retry-http",
      ],
      tests: "exempt",
    },
  ],
});
