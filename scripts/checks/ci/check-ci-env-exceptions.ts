/**
 * Requirements a step provably does not hit. Static analysis in
 * `check-ci-env.ts` is flow-insensitive — it unions every `requireEnv` in a
 * script's import graph regardless of the branch it sits in — so a requirement
 * gated behind a flag the step passes is declared here rather than inferred.
 */
export const STEP_REQUIREMENT_EXCEPTIONS: readonly {
  readonly step: string;
  readonly script: string;
  readonly names: readonly string[];
  readonly reason: string;
}[] = [
  {
    step: "pr-dryrun",
    script: "scripts/release/deploy-site.ts",
    names: [
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "CLOUDFLARE_ACCOUNT_ID",
    ],
    reason:
      "The step runs deploy-site.ts with --dry-run, which does not create the " +
      "R2 client or require its AWS and Cloudflare configuration. The live " +
      "sites step receives those credentials and is checked normally.",
  },
  {
    step: "pr-dryrun",
    script: "scripts/release/scout-site-release.ts",
    names: [
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
      "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
    ],
    reason:
      "Same shape via scripts/lib/scout/scout-site-storage.ts's requireCreds(dryRun): " +
      "every storage-writing subcommand this step runs passes --dry-run. The live " +
      "scout-beta-release step exports both names and is checked normally. " +
      "Backend resolution explicitly reads the checkout catalog, and the PR " +
      "event guard also keeps older generated commands out of handoff storage. " +
      "Live release steps still require their handoff credentials.",
  },
  {
    step: "pr-dryrun",
    script: "packages/homelab/scripts/argocd/argocd.ts",
    names: ["ARGOCD_TOKEN"],
    reason:
      "The step runs every argocd.ts subcommand with --dry-run, and each " +
      "ARGOCD_TOKEN requirement sits behind an `if (!dryRun)` guard — the " +
      "script's own header documents it as 'required unless --dry-run'. The " +
      "steps that call argocd.ts for real (argocd-sync, tofu-cloudflare) " +
      "export ARGOCD_TOKEN in their command and are checked normally.",
  },
  {
    step: "pr-dryrun",
    script: "scripts/release/release.ts",
    names: [
      "LLM_GATEWAY_URL",
      "LLM_GATEWAY_API_KEY",
      "LLM_GATEWAY_HOST",
      "GITHUB_APP_ID",
      "GITHUB_APP_INSTALLATION_ID",
      "GITHUB_APP_PRIVATE_KEY",
    ],
    reason:
      "Its --dry-run returns before GitHub App auth and gateway inference.",
  },
  {
    step: "train-image-smoke",
    script: "ci/scripts/images/bake-images.ts",
    names: [
      "DELIVERY_URL",
      "DELIVERY_API_TOKEN",
      "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
      "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
    ],
    reason:
      "The step runs bake-images.ts --affected (never --push), which skips " +
      "Delivery retainable-image lookups, image-release base queries, and " +
      "SeaweedFS digest handoff writes. The live main images step holds all " +
      "of these credentials and is checked normally.",
  },
];
