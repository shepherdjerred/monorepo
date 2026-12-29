import { defineArchitecture } from "@shepherdjerred/architecture";
import { everythingExcept } from "./architecture/layers.ts";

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
    {
      name: "filesystem-is-leaf-io",
      comment:
        "Filesystem helpers operate on local media files and subtitle tracks using domain rules, shared contracts and subtitle parsing, never application services, automation workflows, database infrastructure, HTTP routes or browser code.",
      from: "filesystem",
      to: everythingExcept("filesystem", "domain", "integrations", "shared"),
    },
    {
      name: "integrations-are-external-adapters",
      comment:
        "External service clients talk to remote APIs using shared contracts, domain types and application errors, never filesystem I/O, HTTP routes, browser code or test fixtures.",
      from: "integrations",
      to: everythingExcept(
        "integrations",
        "application",
        "automation",
        "domain",
        "infrastructure",
        "shared",
      ),
    },
    {
      name: "integrations-tests-only-orchestration",
      comment:
        "Integration tests may use automation provider fixtures and infrastructure test support, but product adapters must not depend on automation or infrastructure.",
      from: "integrations",
      to: ["automation", "infrastructure"],
      tests: "exempt",
    },
    {
      name: "infrastructure-is-server-side-storage",
      comment:
        "Persistence and service wiring run on the server without browser code or direct media filesystem helpers.",
      from: "infrastructure",
      to: everythingExcept(
        "infrastructure",
        "application",
        "automation",
        "domain",
        "integrations",
        "server",
        "shared",
        "testing",
      ),
    },
    {
      name: "infrastructure-does-not-load-server",
      comment:
        "Infrastructure services may implement server route port types and integration tests may exercise routes, but product infrastructure must not load HTTP route modules at runtime.",
      from: "infrastructure",
      to: ["server"],
      tests: "exempt",
      typeImports: "exempt",
    },
    {
      name: "automation-does-not-depend-on-http-or-browser",
      comment:
        "Background automation runs headless workflows and activities; integration tests may exercise HTTP or client models, but product automation must not depend on the HTTP server or browser code.",
      from: "automation",
      to: everythingExcept(
        "automation",
        "application",
        "domain",
        "filesystem",
        "infrastructure",
        "integrations",
        "shared",
        "testing",
      ),
      tests: "exempt",
    },
    {
      name: "server-does-not-import-browser-or-filesystem",
      comment:
        "HTTP routes delegate to application, automation, infrastructure and integrations; they never import browser code or touch local media files directly.",
      from: "server",
      to: everythingExcept(
        "server",
        "application",
        "automation",
        "domain",
        "infrastructure",
        "integrations",
        "shared",
        "testing",
      ),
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
