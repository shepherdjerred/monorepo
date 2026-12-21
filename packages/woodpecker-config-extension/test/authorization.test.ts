import { describe, expect, test } from "vitest";
import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import { authorizePipeline, TRUSTED_ACTORS } from "#src/authorization.ts";
import { PipelineSchema } from "#src/schemas.ts";
import { mergeProducerGrants } from "#src/pipeline/merge/producer.ts";

/**
 * Built through the schema rather than as a bare object literal, so a field
 * this gate depends on cannot quietly stop being parsed.
 */
function pipeline(overrides: Record<string, unknown>) {
  return PipelineSchema.parse({
    event: "pull_request",
    branch: "main",
    commit: "a".repeat(40),
    ref: "refs/pull/1/head",
    forge_url: "https://github.com/shepherdjerred/monorepo/pull/1",
    changed_files: ["README.md"],
    author: "shepherdjerred",
    sender: "shepherdjerred",
    ...overrides,
  });
}

describe("pipeline authorization", () => {
  test("the two automation lanes get disjoint submit-only grants after provisioning", () => {
    const release = fixtureMergeRelease("provisioned");
    expect(mergeProducerGrants("ci-image-pin", { stage: "prepared" })).toEqual(
      [],
    );
    expect(
      mergeProducerGrants("cooklang-release", { stage: "prepared" }),
    ).toEqual([]);
    expect(mergeProducerGrants("ci-image-pin", release)).toEqual([
      {
        secret: "merge-submit-ci-image-pin",
        key: "MERGE_CI_IMAGE_PIN_TOKEN",
        env: "MERGE_CI_IMAGE_PIN_TOKEN",
      },
    ]);
    expect(mergeProducerGrants("cooklang-release", release)).toEqual([
      {
        secret: "merge-submit-cooklang-release",
        key: "MERGE_COOKLANG_RELEASE_TOKEN",
        env: "MERGE_COOKLANG_RELEASE_TOKEN",
      },
    ]);
  });
  test("admits the configured Merge App only as the sender of a signed main push", () => {
    const active = fixtureMergeRelease();
    const { appLogin } = active;
    const main = pipeline({
      event: "push",
      ref: "refs/heads/main",
      sender: appLogin,
      author: appLogin,
    });
    expect(authorizePipeline(main, { stage: "prepared" }).allowed).toBe(false);
    expect(authorizePipeline(main, active)).toEqual({
      allowed: true,
      actorClass: "owner-controlled",
    });
    for (const override of [
      { event: "manual" },
      { event: "pull_request" },
      { ref: "refs/heads/dev" },
      { branch: "dev" },
      { from_fork: true },
      { sender: "other[bot]" },
      { sender: "" },
      { author: "malicious" },
    ]) {
      expect(authorizePipeline({ ...main, ...override }, active).allowed).toBe(
        false,
      );
    }
  });
  test("admits the owner", () => {
    expect(authorizePipeline(pipeline({}))).toEqual({
      allowed: true,
      actorClass: "owner-controlled",
    });
  });

  test("admits the owner's agent account and the repository's bots", () => {
    for (const login of [
      "derrej",
      "long-summer-intern[bot]",
      "justin-principal-engineer[bot]",
      "renovate[bot]",
    ]) {
      const result = authorizePipeline(
        pipeline({ author: login, sender: login }),
      );
      expect(result.allowed, `${login} should be able to run CI`).toBe(true);
    }
  });

  test("refuses an account that is not on the allowlist", () => {
    const result = authorizePipeline(
      pipeline({ author: "mallory", sender: "mallory" }),
    );
    expect(result.allowed).toBe(false);
  });

  test("Justin still requires a trusted sender and a non-fork PR", () => {
    expect(
      authorizePipeline(
        pipeline({
          author: "justin-principal-engineer[bot]",
          sender: "mallory",
        }),
      ).allowed,
    ).toBe(false);
    expect(
      authorizePipeline(
        pipeline({
          author: "justin-principal-engineer[bot]",
          sender: "justin-principal-engineer[bot]",
          from_fork: true,
        }),
      ).allowed,
    ).toBe(false);
    expect(
      authorizePipeline(
        pipeline({
          author: "app/justin-principal-engineer",
          sender: "app/justin-principal-engineer",
        }),
      ).allowed,
    ).toBe(false);
  });

  /**
   * The two identities answer different questions, and a pull request can
   * separate them. Neither alone is sufficient.
   */
  test("refuses a trusted author driven by an untrusted sender", () => {
    const result = authorizePipeline(pipeline({ sender: "mallory" }));
    expect(result).toEqual({
      allowed: false,
      reason: "pipeline sender is not a trusted actor",
    });
  });

  test("refuses an untrusted author re-triggered by a trusted sender", () => {
    const result = authorizePipeline(pipeline({ author: "mallory" }));
    expect(result).toEqual({
      allowed: false,
      reason: "pipeline author is not a trusted actor",
    });
  });

  test("refuses a fork even when both identities are trusted", () => {
    const result = authorizePipeline(pipeline({ from_fork: true }));
    expect(result).toEqual({
      allowed: false,
      reason: "pipeline originates from a fork",
    });
  });

  /**
   * Woodpecker omits `from_fork` when it is false, so an ordinary push arrives
   * without the field. That must read as "not a fork", not as a refusal.
   */
  test("treats an omitted from_fork as not a fork", () => {
    const pushed = PipelineSchema.parse({
      event: "push",
      branch: "main",
      commit: "b".repeat(40),
      ref: "refs/heads/main",
      forge_url: "https://github.com/shepherdjerred/monorepo/commit/b",
      changed_files: [],
      author: "shepherdjerred",
      sender: "shepherdjerred",
    });
    expect(pushed.from_fork).toBe(false);
    expect(authorizePipeline(pushed)).toEqual({
      allowed: true,
      actorClass: "owner-controlled",
    });
  });

  /**
   * A cron pipeline carries neither identity -- Woodpecker records the job
   * name in a separate field and leaves both of these empty. Recurring work in
   * this repository belongs to Temporal, and Woodpecker's own approval gate
   * exempts cron entirely, so this is the only thing refusing it.
   */
  test("refuses a cron pipeline, which carries neither identity", () => {
    const result = authorizePipeline(
      pipeline({ event: "cron", author: "", sender: "" }),
    );
    expect(result).toEqual({
      allowed: false,
      reason: "pipeline author is not a trusted actor",
    });
  });

  /**
   * A manual trigger records the signed-in user who pressed the button as
   * `author` and leaves `sender` empty. Requiring a sender here would refuse
   * every manual build.
   */
  test("admits a manual trigger, which reports no sender", () => {
    const result = authorizePipeline(
      pipeline({ event: "manual", author: "shepherdjerred", sender: "" }),
    );
    expect(result).toEqual({
      allowed: true,
      actorClass: "owner-controlled",
    });
  });

  test("refuses an untrusted manual trigger", () => {
    const result = authorizePipeline(
      pipeline({ event: "manual", author: "mallory", sender: "" }),
    );
    expect(result.allowed).toBe(false);
  });

  /**
   * An empty sender is tolerated only because Woodpecker omits it for
   * pipelines it creates itself. An empty author is never acceptable: no
   * trusted account has an empty login.
   */
  test("refuses an empty author even when the sender is trusted", () => {
    const result = authorizePipeline(pipeline({ author: "" }));
    expect(result).toEqual({
      allowed: false,
      reason: "pipeline author is not a trusted actor",
    });
  });

  /**
   * Closed-world: every account that can run CI -- and so reach production
   * credentials -- is named here. Adding one means editing this list on
   * purpose, in a reviewed change.
   */
  test("allowlists exactly the owner's accounts", () => {
    expect([...TRUSTED_ACTORS].sort()).toEqual([
      "derrej",
      "justin-principal-engineer[bot]",
      "long-summer-intern[bot]",
      "renovate[bot]",
      "shepherdjerred",
    ]);
  });

  test("classifies hosted Renovate separately from owner-controlled bots", () => {
    for (const identities of [
      { author: "renovate[bot]", sender: "renovate[bot]" },
      { author: "shepherdjerred", sender: "renovate[bot]" },
      { author: "renovate[bot]", sender: "shepherdjerred" },
    ]) {
      expect(authorizePipeline(pipeline(identities))).toEqual({
        allowed: true,
        actorClass: "hosted-automation",
      });
    }
  });
});

describe("merge-train pipeline authorization", () => {
  test("admits merge-train and staging pushes only for the configured Merge App", () => {
    const active = fixtureMergeRelease();
    const { appLogin } = active;
    const train = pipeline({
      event: "push",
      branch: "merge-train/MT-42-a1",
      ref: "refs/heads/merge-train/MT-42-a1",
      sender: appLogin,
      author: appLogin,
    });
    expect(authorizePipeline(train, { stage: "prepared" }).allowed).toBe(false);
    expect(authorizePipeline(train, active)).toEqual({
      allowed: true,
      actorClass: "owner-controlled",
    });
    for (const override of [
      { author: "shepherdjerred", sender: "shepherdjerred" },
      { author: "derrej", sender: "derrej" },
      { author: "mallory", sender: "mallory" },
      { author: "shepherdjerred", sender: appLogin },
      { event: "manual", sender: "" },
      { event: "pull_request" },
      { ref: "refs/heads/main" },
      { branch: "merge-train/bad", ref: "refs/heads/merge-train/bad" },
      { from_fork: true },
    ]) {
      expect(authorizePipeline({ ...train, ...override }, active).allowed).toBe(
        false,
      );
    }

    const staging = pipeline({
      event: "push",
      branch: "merge-train-staging/MT-42-a1",
      ref: "refs/heads/merge-train-staging/MT-42-a1",
      sender: appLogin,
      author: "shepherdjerred",
    });
    expect(authorizePipeline(staging, active).allowed).toBe(true);
    expect(
      authorizePipeline(
        { ...staging, author: "mallory", sender: "mallory" },
        active,
      ).allowed,
    ).toBe(false);
  });
});
