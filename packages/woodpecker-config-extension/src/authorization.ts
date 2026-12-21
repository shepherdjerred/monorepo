/**
 * Who this CI will generate a pipeline for.
 *
 * CI runs on one person's hardware for one person's repository, and its steps
 * mount production credentials: Cloudflare and Tailscale tokens, an ArgoCD
 * token, OpenTofu state keys, an npm token, a GitHub App private key. There is
 * no audience for whom running it is worth that exposure except the owner and
 * the accounts acting on his behalf -- his agent account and his bots -- so
 * everyone else is refused here.
 *
 * This is the layer that can be reviewed in a pull request. Woodpecker's own
 * `require_approval` / `approval_allowed_users` settings are the authoritative
 * gate -- they block a pipeline before any step is scheduled -- but they live
 * in the server's database, where nothing in this repository can assert them.
 * The allowlist below lives in the extension's deployed image instead. A
 * branch cannot edit it into permitting itself, because the extension serves
 * the image it was deployed from rather than the branch under test.
 */

import type { Pipeline } from "#src/schemas.ts";
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import {
  isMergeTrainRef,
  isMergeTrainStagingBranch,
  parseMergeTrainBranch,
} from "#src/pipeline/merge/train-ref.ts";
import { isPrVerificationEvent } from "#src/pr-event.ts";

const REPOSITORY_BOT = "long-summer-intern[bot]";
const RENOVATE_BUNDLE_HEAD = /^chore\/renovate-bundle-[0-9a-f]{16}$/u;

/**
 * Forge logins permitted to start a pipeline.
 *
 * These are GitHub logins as they appear in a webhook's `sender`, not git
 * commit identities: work pushed with the GitHub App's token is authored by
 * `CI Bot <ci@sjer.red>` but sent by the app's bot user, and it is the sender
 * that is authenticated. App bots carry the `[bot]` suffix in this form.
 */
export const OWNER_CONTROLLED_ACTORS: readonly string[] = [
  "shepherdjerred",
  // The owner's agent account: coding-agent sessions push branches and open
  // pull requests as this user, so their changes build like his own.
  "derrej",
  // The repository's own GitHub App: release commits and the CI image refresh
  // lanes all push under this identity.
  REPOSITORY_BOT,
  // The local Tracker queue publishes its owner-requested work under this App.
  "justin-principal-engineer[bot]",
];

/** Hosted systems whose proposed code must not receive credentials by default. */
export const HOSTED_AUTOMATION_ACTORS: readonly string[] = [
  // Mend-hosted Renovate. Dependency pull requests must still build.
  "renovate[bot]",
];

export const TRUSTED_ACTORS: readonly string[] = [
  ...OWNER_CONTROLLED_ACTORS,
  ...HOSTED_AUTOMATION_ACTORS,
];

export type ActorClass = "owner-controlled" | "hosted-automation";

export type AuthorizationResult =
  | { readonly allowed: true; readonly actorClass: ActorClass }
  | { readonly allowed: false; readonly reason: string };

/** Credential grants require the owner to review an automated proposal's SHA. */
export function requiresPrHeadApproval(
  pipeline: Pipeline,
  actorClass: ActorClass,
): boolean {
  if (!isPrVerificationEvent(pipeline)) return false;
  if (actorClass === "hosted-automation") return true;
  if (pipeline.author !== REPOSITORY_BOT) return false;

  // Woodpecker signs the GitHub PR source:target refspec. `branch` is the
  // target, so looking there would miss a bundle proposed against main.
  const [source = "", target, extra] = pipeline.refspec.split(":");
  const validRefspec =
    extra === undefined && source !== "" && target === pipeline.branch;
  return !validRefspec || RENOVATE_BUNDLE_HEAD.test(source);
}

/**
 * Decide whether a pipeline may be generated.
 *
 * Both identities Woodpecker reports have to be trusted, because they answer
 * different questions and a pull request can separate them. `author` is the
 * account that opened the pull request; `sender` is the account whose action
 * produced this particular event. Checking only `author` would let an
 * untrusted account drive new commits into a trusted account's pull request;
 * checking only `sender` would accept an untrusted pull request re-triggered
 * by a trusted one.
 *
 * `sender` is checked only when Woodpecker actually reports one. A webhook
 * always carries both, so the pull request case above is fully covered; but
 * pipelines Woodpecker creates itself fill in only what they know. A manual
 * trigger records the signed-in user who pressed the button as `author` and
 * leaves `sender` empty, and demanding a sender there would refuse every
 * manual build. A cron records neither, which is why it is refused: the empty
 * string is not a trusted actor. That refusal matters, because Woodpecker's
 * own approval gate exempts cron and manual pipelines entirely, leaving this
 * the only thing in front of a cron -- and recurring work in this repository
 * belongs to Temporal, so a cron reaching here is something nobody reviewed.
 *
 * Forks are refused outright rather than allowlisted. A fork's pull request is
 * the one path by which an account with no write access reaches this pipeline,
 * and the owner works from branches in the repository itself, so the rule
 * costs nothing it needs to permit.
 */
function isAuthorizedMergeTrainPush(
  pipeline: Pipeline,
  release: MergeRelease,
): boolean {
  return (
    release.stage !== "prepared" &&
    pipeline.event === "push" &&
    parseMergeTrainBranch(pipeline.branch) !== undefined &&
    pipeline.ref === `refs/heads/${pipeline.branch}` &&
    pipeline.sender === release.appLogin &&
    pipeline.author === release.appLogin
  );
}

function isMergeAppControlledPush(
  pipeline: Pipeline,
  release: MergeRelease,
): boolean {
  if (
    release.stage === "prepared" ||
    pipeline.event !== "push" ||
    pipeline.sender !== release.appLogin
  ) {
    return false;
  }
  const isMain =
    pipeline.branch === "main" && pipeline.ref === "refs/heads/main";
  const isStaging =
    isMergeTrainStagingBranch(pipeline.branch) &&
    pipeline.ref === `refs/heads/${pipeline.branch}`;
  return isMain || isStaging;
}

export function authorizePipeline(
  pipeline: Pipeline,
  release: MergeRelease = MERGE_RELEASE,
): AuthorizationResult {
  if (pipeline.from_fork) {
    return { allowed: false, reason: "pipeline originates from a fork" };
  }

  if (isMergeTrainRef(pipeline)) {
    return isAuthorizedMergeTrainPush(pipeline, release)
      ? { allowed: true, actorClass: "owner-controlled" }
      : {
          allowed: false,
          reason: "merge-train refs are restricted to the configured merge app",
        };
  }

  const trusted = new Set(TRUSTED_ACTORS);
  // The isolated merger can originate a real main push or a merge-train
  // staging ref push. Its identity never admits a PR, fork, manual run, or
  // push with an unsigned sender.
  if (
    release.stage !== "prepared" &&
    isMergeAppControlledPush(pipeline, release)
  ) {
    trusted.add(release.appLogin);
  }
  if (!trusted.has(pipeline.author)) {
    return { allowed: false, reason: "pipeline author is not a trusted actor" };
  }
  if (pipeline.sender !== "" && !trusted.has(pipeline.sender)) {
    return { allowed: false, reason: "pipeline sender is not a trusted actor" };
  }

  return {
    allowed: true,
    actorClass:
      HOSTED_AUTOMATION_ACTORS.includes(pipeline.author) ||
      HOSTED_AUTOMATION_ACTORS.includes(pipeline.sender)
        ? "hosted-automation"
        : "owner-controlled",
  };
}
