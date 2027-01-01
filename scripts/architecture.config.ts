import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * Directional layer boundaries and entry-point ownership across the root
 * `scripts/` workspace. The entry scripts beside this file sit at the package
 * root, which a source root cannot name. `observability/local-stack` is a
 * separate package.
 */
export default defineArchitecture({
  sourceRoots: [
    "checks",
    "ci",
    "generate",
    "lib",
    "misc",
    "onepassword",
    "release",
    "tools",
  ],
  boundaries: [
    {
      name: "lib-stays-below-generate-misc-release",
      comment:
        "Shared library utilities under lib/ stay below code generators, operator scaffolding, and release CLIs.",
      from: "lib",
      to: ["generate", "misc", "release"],
      tests: "exempt",
    },
    {
      name: "lib-artifacts-is-leaf",
      comment:
        "Artifact packaging helpers under lib/artifacts/ are leaf libraries and must not import checks, ci runners, or CLI tools.",
      from: "lib/artifacts",
      to: ["checks", "ci", "tools"],
      tests: "exempt",
    },
    {
      name: "lib-ci-is-leaf",
      comment:
        "CI protocol and handoff libraries under lib/ci/ stay reusable below checks, ci entrypoints, and CLI tools.",
      from: "lib/ci",
      to: ["checks", "ci", "tools"],
      tests: "exempt",
    },
    {
      name: "lib-delivery-is-leaf",
      comment:
        "Delivery transport helpers under lib/delivery/ stay reusable leaf utilities below checks, ci, and tools.",
      from: "lib/delivery",
      to: ["checks", "ci", "tools"],
    },
    {
      name: "lib-lcov-stays-below-checks-and-tools",
      comment:
        "Coverage parsing and baseline helpers under lib/lcov/ stay below compliance checks and CLI tools.",
      from: "lib/lcov",
      to: ["checks", "tools"],
    },
    {
      name: "lib-sites-stays-below-ci-and-tools",
      comment:
        "Static-site build helpers under lib/sites/ stay independent of CI runners and standalone developer tools.",
      from: "lib/sites",
      to: ["ci", "tools"],
    },
    {
      name: "generate-depends-on-lib-only",
      comment:
        "Code generators under generate/ depend only on shared lib/ utilities and stay independent of checks, ci, misc, release, and tools.",
      from: "generate",
      to: ["checks", "ci", "misc", "release", "tools"],
      tests: "exempt",
    },
    {
      name: "tools-stays-below-ci-generate-release",
      comment:
        "Developer and linter CLI tools under tools/ stay below CI runners, code generators, and release scripts.",
      from: "tools",
      to: ["ci", "generate", "release"],
    },
    {
      name: "checks-stays-independent-of-release-and-ci-runners",
      comment:
        "Compliance and static-analysis checks under checks/ stay independent of release scripts, CI orchestration runners, and service scaffolding.",
      from: "checks",
      to: [
        "release",
        "ci/draft",
        "ci/image-refresh",
        "ci/junit",
        "ci/merge-guard",
        "ci/mutation",
        "ci/test-engine",
        "ci/train-gates",
        "ci/verify",
        "misc/new-service",
      ],
    },
    {
      name: "ci-stays-independent-of-tools-generate-misc-release",
      comment:
        "CI runners and manifests under ci/ stay independent of developer tools, code generators, misc scaffolding, and release scripts.",
      from: "ci",
      to: ["generate", "misc", "release", "tools"],
    },
    {
      name: "ci-verify-stays-below-checks-and-orchestrators",
      comment:
        "Verification helpers under ci/verify/ stay below compliance checks and top-level draft/train-gate orchestrators.",
      from: "ci/verify",
      to: ["checks", "ci/draft", "ci/train-gates"],
      tests: "exempt",
    },
    {
      name: "release-stays-independent-of-checks-generate-misc-tools",
      comment:
        "Release and deployment CLIs under release/ depend on lib/ and CI metadata, never checks, generators, misc scaffolding, or developer tools.",
      from: "release",
      to: ["checks", "generate", "misc", "tools"],
    },
    {
      name: "misc-stays-independent-of-ci-generate-release-tools",
      comment:
        "Operator scaffolding and miscellaneous scripts under misc/ stay independent of CI runners, code generators, release scripts, and developer tools.",
      from: "misc",
      to: ["ci", "generate", "release", "tools"],
      tests: "exempt",
    },
  ],
  owners: [
    {
      name: "lib-gates-entry-is-an-entry-point",
      comment:
        "The local submit-gate runner is invoked only by the root scripts/gates.ts entry point.",
      module: "lib/gates/gates",
    },
    {
      name: "lib-sites-is-for-release",
      comment:
        "Static-site build and IndexNow helpers under lib/sites/ belong to release scripts only.",
      module: "lib/sites",
      allowedFrom: ["release"],
    },
    {
      name: "release-refiner-is-for-release",
      comment:
        "The LLM release refiner runner belongs to release/release.ts only.",
      module: "lib/release-refiner",
      allowedFrom: ["release/release.ts"],
    },
    {
      name: "train-gates-is-an-entry-point",
      comment:
        "The Merge Train gate runner is a top-level CI entry point and must not be imported by other modules.",
      module: "ci/train-gates",
    },
    {
      name: "draft-preflight-is-an-entry-point",
      comment:
        "The draft PR preflight runner is a top-level CI entry point and must not be imported by other modules.",
      module: "ci/draft/preflight",
    },
    {
      name: "release-cli-is-an-entry-point",
      comment:
        "The release CLI is a top-level entry point and must not be imported by other modules.",
      module: "release/release",
    },
    {
      name: "deploy-site-is-an-entry-point",
      comment:
        "The static-site deploy CLI is a top-level entry point and must not be imported by other modules.",
      module: "release/deploy-site",
    },
  ],
});
