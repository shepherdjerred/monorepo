import { App } from "cdktn";
import { expect, test } from "vitest";
import { z } from "zod";
import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import { ResourcesSchema } from "#src/testing.ts";
import { withoutGeneratorMetadata } from "#scripts/synth.ts";
import { GithubStack } from "./github.ts";

const VariablesSchema = z.record(z.string(), z.unknown());

function synthesize(stage: "active" | "provisioned") {
  const app = new App({
    context: {
      excludeStackIdFromLogicalIds: "true",
      allowSepCharsInLogicalIds: "true",
    },
  });
  const stack = new GithubStack(app, fixtureMergeRelease(stage));
  const { resource, variable } = stack.toTerraform();
  return {
    resource: ResourcesSchema.parse(withoutGeneratorMetadata(resource)),
    variable:
      variable === undefined
        ? {}
        : VariablesSchema.parse(withoutGeneratorMetadata(variable)),
  };
}

test("provisioning credentials alone cannot switch off current merging", () => {
  const { resource: provisioned } = synthesize("provisioned");
  expect(provisioned["github_repository"]?.["monorepo"]).toMatchObject({
    allow_auto_merge: true,
  });
  expect(
    provisioned["github_repository_ruleset"]?.["monorepo_merge_writer"],
  ).toBeUndefined();
  expect(
    provisioned["github_repository_ruleset"]?.["monorepo_merge_train_refs"],
  ).toBeUndefined();
});

test("the active App has only an update exception on PRs and cannot skip any check", () => {
  const { resource: active, variable } = synthesize("active");
  const rules = active["github_repository_ruleset"];
  const admin = {
    actor_id: 5,
    actor_type: "RepositoryRole",
    bypass_mode: "pull_request",
  };
  expect(active["github_repository"]?.["monorepo"]).toMatchObject({
    allow_auto_merge: false,
    vulnerability_alerts: false,
  });
  expect(active["github_repository"]?.["shepherdjerred"]).toMatchObject({
    allow_auto_merge: true,
  });
  expect(rules?.["monorepo_merge_writer"]).toEqual({
    repository: "${github_repository.monorepo.name}",
    name: "merge-writer",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    bypass_actors: [
      { actor_id: 123, actor_type: "Integration", bypass_mode: "exempt" },
      admin,
    ],
    rules: { update: true },
  });
  expect(rules?.["monorepo_merge_train_refs"]).toEqual({
    repository: "${github_repository.monorepo.name}",
    name: "merge-train-refs",
    target: "branch",
    enforcement: "active",
    conditions: {
      ref_name: {
        include: [
          "refs/heads/merge-train/*",
          "refs/heads/merge-train-staging/*",
        ],
        exclude: [],
      },
    },
    bypass_actors: [
      { actor_id: 123, actor_type: "Integration", bypass_mode: "always" },
      { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
    ],
    rules: { creation: true, update: true, deletion: true },
  });
  expect(Object.keys(variable)).toEqual(["github_token"]);
  expect(rules?.["monorepo_main"]).toMatchObject({
    bypass_actors: [admin],
    rules: {
      deletion: true,
      non_fast_forward: true,
      required_linear_history: true,
      pull_request: { allowed_merge_methods: ["squash"] },
      required_status_checks: {
        strict_required_status_checks_policy: false,
        required_check: [
          { context: "ci/merge-conflict" },
          { context: "ci/code-review" },
        ],
      },
    },
  });
});
