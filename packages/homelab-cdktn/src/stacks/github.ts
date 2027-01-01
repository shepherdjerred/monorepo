import type { Construct } from "constructs";
import {
  MERGE_RELEASE,
  MERGE_WRITER_RULESET,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { Fn, TerraformVariable } from "cdktn";
import { GithubProvider } from "#generated/providers/github/provider/index.ts";
import { IssueLabel } from "#generated/providers/github/issue-label/index.ts";
import { Repository } from "#generated/providers/github/repository/index.ts";
import { RepositoryRuleset } from "#generated/providers/github/repository-ruleset/index.ts";
import { RepositoryWebhook } from "#generated/providers/github/repository-webhook/index.ts";
import { HomelabStack, pinnedProviderVersion } from "#src/homelab-stack.ts";

const TOKEN_PREFIXES = ["github_pat_", "ghp_", "ghs_", "ghu_"];
const adminRecovery = {
  actorId: 5,
  actorType: "RepositoryRole",
  bypassMode: "pull_request",
};

/** Repository settings, the `main` ruleset and the pr-bot webhook. */
export class GithubStack extends HomelabStack {
  constructor(scope: Construct, release: MergeRelease = MERGE_RELEASE) {
    super(scope, "github", {
      requiredVersion: ">= 1.6.0",
      providerConstraints: {
        github: pinnedProviderVersion(
          "registry.opentofu.org/integrations/github",
        ),
      },
    });

    const token = new TerraformVariable(this, "github_token", {
      description:
        "GitHub token used by the GitHub provider for repository and ruleset management",
      type: "string",
      sensitive: true,
    });
    // A validation refers to its own variable, so it is added once the
    // variable exists: a raw "${var.…}" string passed to Fn is escaped.
    token.addValidation({
      condition: Fn.anytrue(
        TOKEN_PREFIXES.map((prefix) =>
          Fn.startswith(token.stringValue, prefix),
        ),
      ),
      errorMessage:
        "github_token must be a GitHub fine-grained PAT (github_pat_), classic PAT (ghp_), GitHub App installation token (ghs_), or GitHub App user token (ghu_).",
    });

    new GithubProvider(this, "github", {
      owner: "shepherdjerred",
      token: token.stringValue,
    });

    const monorepo = new Repository(this, "monorepo", {
      name: "monorepo",
      description: "Monorepo for all of my projects",
      visibility: "public",
      hasIssues: true,
      hasProjects: false,
      hasWiki: false,
      deleteBranchOnMerge: true,
      allowAutoMerge: release.stage !== "active",
      allowUpdateBranch: true,
      allowSquashMerge: true,
      allowMergeCommit: false,
      allowRebaseMerge: false,
      squashMergeCommitTitle: "PR_TITLE",
      squashMergeCommitMessage: "COMMIT_MESSAGES",
      vulnerabilityAlerts: false,
    });

    new IssueLabel(this, "scout_support", {
      repository: monorepo.name,
      name: "scout-support",
      color: "0e8a86",
      description: "Routes a public Scout for LoL issue to Support",
    });

    new Repository(this, "shepherdjerred", {
      name: "shepherdjerred",
      description: "My profile README",
      visibility: "public",
      hasIssues: true,
      hasProjects: false,
      hasWiki: false,
      deleteBranchOnMerge: true,
      allowAutoMerge: true,
      allowUpdateBranch: true,
      allowSquashMerge: false,
      allowMergeCommit: true,
      allowRebaseMerge: true,
    });

    this.addMainRuleset(monorepo, release.stage === "active");
    if (release.stage === "active") {
      this.addWriterRuleset(monorepo, release.appId);
      this.addMergeTrainRefsRuleset(monorepo, release.appId);
    }
    this.addWebhooks(monorepo);
  }

  /**
   * Branch protection is a ruleset rather than `github_branch_protection`:
   * the old resource used GraphQL and hung on refresh; rulesets use REST.
   */
  private addMainRuleset(monorepo: Repository, exclusive: boolean): void {
    const ruleset = new RepositoryRuleset(this, "monorepo_main", {
      name: "main",
      repository: monorepo.name,
      target: "branch",
      enforcement: "active",
      conditions: {
        refName: { include: ["~DEFAULT_BRANCH"], exclude: [] },
      },
      rules: {
        deletion: true,
        nonFastForward: true,
        requiredLinearHistory: true,
        ...(exclusive
          ? { pullRequest: { allowedMergeMethods: ["squash"] } }
          : {}),
        requiredStatusChecks: {
          strictRequiredStatusChecksPolicy: false,
          requiredCheck: [
            // ci/merge-conflict is posted by the Temporal worker rather than
            // by CI: a locally-computed merge-tree result against main, from
            // packages/temporal/src/activities/maintenance/check-pr-merge-conflicts.ts
            // whenever main moves (singleton workflow) or a PR head moves
            // (per-PR workflow). The activity NEVER reads GitHub's
            // `mergeable` field: a local 3-way merge is deterministic and
            // GitHub's lazy field is not.
            //
            // ROLLOUT ORDERING: do NOT apply this entry until BOTH
            //   (1) the temporal worker pod is running the merge-conflict
            //       activity, and
            //   (2) a one-off `kind: "all-prs"` workflow run has backfilled
            //       statuses on every currently-open PR.
            // Applying earlier blocks every open PR on a missing required
            // check. Ships in the same apply as the `push` event
            // subscription of the pr-bot webhook below.
            { context: "ci/merge-conflict" },
            // ci/code-review is posted by Temporal's `prCodeReviewWorkflow` on
            // `temporal-repo-worker` rather than by Woodpecker CI: it runs
            // automated multi-provider code review outside PR CI pods and
            // updates the commit status as findings arrive or are resolved.
            //
            // ROLLOUT ORDERING: do NOT apply this entry until `temporal/prod`
            // is running the code-review workflows on `temporal-repo-worker`.
            // Applying earlier blocks every open PR on a missing required
            // check.
            { context: "ci/code-review" },
            // Merge-Train-First: `ci/woodpecker/pr/ci-complete` is
            // intentionally omitted on `main`. Full CI runs once per coalesced
            // batch on `merge-train/*`, enforced by the exclusive
            // `merge-writer` App before landing, while `main` keeps review,
            // conflict, squash-only, and linear-history checks unbypassable by
            // the App.
          ],
        },
      },
      // A repository admin can merge a reviewed PR during a CI control-plane
      // bootstrap without gaining an exemption for direct pushes.
      bypassActors: [adminRecovery],
    });
    ruleset.importFrom("monorepo:11098884");
  }

  /** Exempt the exclusive Merge App from the update-only writer lock so
   * GitHub's native stacked-PR `merge-async` API (which rejects explicit
   * `bypass_rules: true` requests) can land verified stacks atomically. The
   * separate `main` ruleset grants zero bypass to the App and still enforces
   * PR-only squash merges, linear history, and all required status checks. */
  private addWriterRuleset(monorepo: Repository, appId: number) {
    new RepositoryRuleset(this, "monorepo_merge_writer", {
      name: MERGE_WRITER_RULESET,
      repository: monorepo.name,
      target: "branch",
      enforcement: "active",
      conditions: { refName: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
      rules: { update: true },
      bypassActors: [
        {
          actorId: appId,
          actorType: "Integration",
          bypassMode: "exempt",
        },
        adminRecovery,
      ],
    });
  }

  /** Restrict creation, update, and deletion of merge-train refs exclusively
   * to the configured Merge App and repository admin recovery. */
  private addMergeTrainRefsRuleset(monorepo: Repository, appId: number): void {
    new RepositoryRuleset(this, "monorepo_merge_train_refs", {
      name: "merge-train-refs",
      repository: monorepo.name,
      target: "branch",
      enforcement: "active",
      conditions: {
        refName: {
          include: [
            "refs/heads/merge-train/*",
            "refs/heads/merge-train-staging/*",
          ],
          exclude: [],
        },
      },
      rules: { creation: true, update: true, deletion: true },
      bypassActors: [
        {
          actorId: appId,
          actorType: "Integration",
          bypassMode: "always",
        },
        {
          actorId: 5,
          actorType: "RepositoryRole",
          bypassMode: "always",
        },
      ],
    });
  }

  /**
   * Repository webhooks for shepherdjerred/monorepo.
   *
   * INCIDENT (2026-07-31): the pre-existing hooks were adopted with an
   * import, which fills state's `configuration.secret` from a GitHub read,
   * and GitHub ALWAYS answers with the masked placeholder "********". With
   * `ignore_changes = [configuration[0].secret]` the diff was hidden, but
   * the placeholder was still resent in the full `configuration` payload
   * whenever any other attribute changed. PR #1863 changed pr_bot's
   * `events`; the apply wrote the literal "********" as the real secret and
   * silently broke the live webhook's HMAC verification for about a day.
   *
   * Neither secret is knowable here (they are owned by the receiving end),
   * so the webhook is frozen with `ignore_changes = all`: no apply may send
   * any attribute of it again.
   */
  private addWebhooks(monorepo: Repository): void {
    // CI moved to Woodpecker, which registers its own webhook when a
    // repository is activated. `removed` rather than a deletion keeps the
    // old Buildkite address out of state without touching GitHub.
    this.removeFromState("github_repository_webhook.buildkite");

    // Feeds the temporal worker's GitHub event bridge
    // (packages/temporal/src/event-bridge/github-webhook.ts). The HMAC
    // secret on both ends is GITHUB_WEBHOOK_SECRET from 1Password.
    //
    // ROLLOUT ORDERING: the `push` event ships the ci/merge-conflict check;
    // same constraint as the required check in the ruleset above.
    const prBot = new RepositoryWebhook(this, "pr_bot", {
      repository: monorepo.name,
      configuration: {
        url: "https://pr-bot.sjer.red/webhook",
        contentType: "json",
        insecureSsl: false,
      },
      active: true,
      // `push` drives the main-branch merge-conflict backfill and
      // `pull_request` drives the per-PR merge-conflict check.
      events: ["pull_request", "push"],
      lifecycle: {
        // BREAK-GLASS: state holds the masked placeholder "********"
        // captured at import, and GitHub accepts that literal string as a
        // real secret write. See the incident note above.
        ignoreChanges: "all",
      },
    });
    prBot.importFrom("monorepo/616025071");
  }
}
