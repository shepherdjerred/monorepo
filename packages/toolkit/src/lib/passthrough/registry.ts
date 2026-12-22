import { isAgentEnvironment } from "#lib/tracker/actor.ts";
import {
  hasTemporalHomelabProfile,
  TEMPORAL_HOMELAB_ADDRESS,
  TEMPORAL_HOMELAB_NAMESPACE,
  TEMPORAL_HOMELAB_TLS,
} from "./temporal.ts";
import type { PassthroughSpec } from "./types.ts";

const GIT_SPICE_SPEC: PassthroughSpec = {
  executable: "git-spice",
  defaultArgs: [
    {
      args: ["--no-prompt"],
      overrideFlags: ["--prompt", "--no-prompt"],
      skipWhenFirstArgumentIs: [
        "--help",
        "-h",
        "--version",
        "version",
        "auth",
        "shell",
      ],
      whenEnvironment: isAgentEnvironment,
      // git-spice expands shorthands (`bc`, `bs`, `rs`, `rbc`, `bm`) only when
      // they appear as argv[1]; appending `--no-prompt` before `--` preserves
      // shorthand expansion while still disabling interactive prompts.
      position: "append",
    },
  ],
};

export function createPassthroughRegistry(
  gcxSpec: (prefixArgs?: readonly string[]) => PassthroughSpec,
): ReadonlyMap<string, PassthroughSpec> {
  return new Map([
    [
      "gh",
      {
        executable: "gh",
        defaultEnvironment: [
          {
            name: "GH_REPO",
            value: "shepherdjerred/monorepo",
            overrideFlags: ["--repo", "-R"],
          },
        ],
      },
    ],
    // WOODPECKER_TOKEN stays operator-provided, but the server address is not
    // a secret and is the same every time. Defaulting it also disarms a real
    // trap: upstream uses WOODPECKER_SERVER for the AGENT's gRPC endpoint and
    // for the CLI's HTTP address, so an environment carrying the gRPC value
    // for the agent would silently point the CLI at the wrong port. This
    // repository keeps the HTTP origin under WOODPECKER_URL and hands the CLI
    // its own value here.
    [
      "woodpecker",
      {
        executable: "woodpecker-cli",
        defaultEnvironment: [
          {
            name: "WOODPECKER_SERVER",
            value: "https://woodpecker.sjer.red",
            overrideFlags: ["--server"],
          },
        ],
      },
    ],
    ["git-spice", GIT_SPICE_SPEC],
    ["spice", GIT_SPICE_SPEC],
    ["grafana", gcxSpec()],
    ["prom", gcxSpec(["metrics"])],
    ["loki", gcxSpec(["logs"])],
    ["tempo", gcxSpec(["traces"])],
    [
      "temporal",
      {
        executable: "temporal",
        defaultArgs: [
          {
            args: ["--profile", "homelab"],
            overrideFlags: ["--profile", "--address"],
            overrideEnvironment: ["TEMPORAL_ADDRESS"],
            skipWhenFirstArgumentIs: ["--help", "-h", "--version", "-v"],
            whenEnvironment: (env) => hasTemporalHomelabProfile(env),
          },
        ],
        defaultEnvironment: [
          {
            name: "TEMPORAL_ADDRESS",
            value: TEMPORAL_HOMELAB_ADDRESS,
            overrideFlags: ["--profile", "--address"],
            skipWhenFirstArgumentIs: ["--help", "-h", "--version", "-v"],
            whenEnvironment: (env) => !hasTemporalHomelabProfile(env),
          },
          {
            name: "TEMPORAL_NAMESPACE",
            value: TEMPORAL_HOMELAB_NAMESPACE,
            overrideFlags: ["--profile", "--address", "--namespace", "-n"],
            overrideEnvironment: ["TEMPORAL_ADDRESS"],
            skipWhenFirstArgumentIs: ["--help", "-h", "--version", "-v"],
            whenEnvironment: (env) => !hasTemporalHomelabProfile(env),
          },
          {
            name: "TEMPORAL_TLS",
            value: TEMPORAL_HOMELAB_TLS,
            overrideFlags: ["--profile", "--address", "--tls"],
            overrideEnvironment: ["TEMPORAL_ADDRESS"],
            skipWhenFirstArgumentIs: ["--help", "-h", "--version", "-v"],
            whenEnvironment: (env) => !hasTemporalHomelabProfile(env),
          },
        ],
      },
    ],
    [
      "argocd",
      {
        executable: "argocd",
        defaultArgs: [{ args: ["--grpc-web"], overrideFlags: ["--grpc-web"] }],
        defaultEnvironment: [
          {
            name: "ARGOCD_SERVER",
            value: "argocd.tailnet-1a49.ts.net",
            overrideFlags: ["--server"],
          },
        ],
      },
    ],
    ["cf", { executable: "cf" }],
    ["tailscale", { executable: "tailscale" }],
  ]);
}
