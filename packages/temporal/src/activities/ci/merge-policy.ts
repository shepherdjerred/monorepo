import { MERGE_WRITER_RULESET } from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";

const repo = "shepherdjerred/monorepo";
const repository = z.object({
  default_branch: z.literal("main"),
  allow_auto_merge: z.literal(false),
  allow_squash_merge: z.literal(true),
});
const effectiveRule = z.object({
  type: z.string(),
  ruleset_id: z.int().positive(),
  ruleset_source: z.string(),
  ruleset_source_type: z.string(),
  parameters: z
    .object({
      required_status_checks: z
        .array(z.object({ context: z.string() }))
        .optional(),
      allowed_merge_methods: z.array(z.string()).optional(),
    })
    .nullish(),
});
const writer = z.object({
  id: z.int().positive(),
  name: z.literal(MERGE_WRITER_RULESET),
  target: z.literal("branch"),
  enforcement: z.literal("active"),
  rules: z.tuple([z.object({ type: z.literal("update") })]),
});
const MERGE_TRAIN_REFS_RULESET = "merge-train-refs";
const rulesetSummary = z.object({
  id: z.int().positive(),
  name: z.string(),
  target: z.string(),
  enforcement: z.string(),
});
const mandatory = ["ci/merge-conflict", "ci/code-review"];

function writerRuleId(input: unknown) {
  const rules = z
    .array(effectiveRule)
    .parse(input)
    .filter(
      (rule) =>
        rule.ruleset_source === repo &&
        rule.ruleset_source_type === "Repository",
    );
  const updates = rules.filter((rule) => rule.type === "update");
  const id = updates[0]?.ruleset_id;
  if (id === undefined || updates.length !== 1) return;
  const independent = rules.filter((rule) => rule.ruleset_id !== id);
  const pr = independent.some(
    (rule) =>
      rule.type === "pull_request" &&
      rule.parameters?.allowed_merge_methods?.join(",") === "squash",
  );
  const contexts = new Set(
    independent
      .filter((rule) => rule.type === "required_status_checks")
      .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
      .map((check) => check.context),
  );
  return pr && mandatory.every((name) => contexts.has(name)) ? id : undefined;
}

/** A ruleset reader can check effective protections but GitHub only exposes
 * the bypass list to ruleset writers. Check that list independently at cutover. */
export async function verifyMergePolicy(
  token: string,
  signal: AbortSignal,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
  async function read(path: string): Promise<unknown> {
    const response = await request(
      "https://api.github.com/repos/" + repo + path,
      {
        headers: {
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2026-03-10",
        },
        redirect: "error",
        signal,
      },
    );
    if (!response.ok)
      throw new Error("Cannot verify Merge repository authority");
    return response.json();
  }
  try {
    const [config, rules, rulesets] = await Promise.all([
      read(""),
      read("/rules/branches/main"),
      read("/rulesets"),
    ]);
    if (!repository.safeParse(config).success) return false;
    const hasTrainRefs = z
      .array(rulesetSummary)
      .parse(rulesets)
      .some(
        (entry) =>
          entry.name === MERGE_TRAIN_REFS_RULESET &&
          entry.target === "branch" &&
          entry.enforcement === "active",
      );
    if (!hasTrainRefs) return false;
    const id = writerRuleId(rules);
    return (
      id !== undefined &&
      writer.parse(await read("/rulesets/" + String(id))).id === id
    );
  } catch {
    signal.throwIfAborted();
    return false;
  }
}
