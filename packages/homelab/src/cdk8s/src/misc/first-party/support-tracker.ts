import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

/** Only Support and Tracker receive the scoped AI issue integration token. */
export function supportTrackerIssuesToken(chart: Chart): EnvValue {
  const item = onePasswordSecret(
    chart,
    "support-tracker-issues",
    "ynxht5rxfu7qt3p6j2xgj52jia",
  );
  return EnvValue.fromSecretValue({
    secret: Secret.fromSecretName(
      chart,
      "support-tracker-issues-ref",
      item.name,
    ),
    key: "password",
  });
}
