# @shepherdjerred/iris-daemon

First-party personal assistant daemon for `jobs` combining `iris-brain` (control plane, FreeHand agent loop via `@shepherdjerred/llm-runtime`, Intelligent UI streaming compiler, Hono + tRPC + SSE API) and `iris-node` (macOS Seatbelt bash sandbox + AF_UNIX Approval Broker for `iris-cred` and `iris-send`).

## Shell sandbox

Everything the model runs goes through `sandbox-exec` with a profile that denies
by default (`src/node/sandbox/seatbelt-profile.ts`).

|         | Allowed                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------- |
| Read    | The system, `~/.iris` (not `secrets` or `run`), Documents, Downloads, Desktop, `git`           |
| Write   | This chat's folder, the workspace, `MEMORY.md`, `~/.iris/sandbox/{tmp,cache}`                  |
| Network | The public internet through `src/node/sandbox/egress-proxy.ts`, and Artifacts                  |
| Refused | `/tmp`, the tailnet, the home network, this Mac's own ports, apps, background jobs, Herdr, SSH |

A tool that needs more runs in the daemon, behind the approval broker. Each
command gets a random token, and the broker takes the chat from that token, not
from the request. The browser that Iris drives cannot load this machine's own
sites, so it cannot approve anything.

At each start, `src/node/sandbox/escape-check.ts` tries the known ways out. If one works,
the shell tools stay off, a notification goes out, `/healthz` reports
`"sandbox":"blocked"`, and `scripts/deploy-jobs.ts` fails. Add a probe there for
every new way out, and add a Mach service to the profile only when a tool fails
without it.

Known limits: a command can send anything it can read to the public internet, and
`<(...)` fails with Apple's own tools.

## Live Minecraft access

`mc` runs `toolkit mc --target live` through the approval broker. Reads run
immediately, and every change to the server asks once per chat (`mc:live`). The
broker passes `MC_BRIDGE_TOKEN` from `~/.iris/secrets/env` to `mc` alone, points it
at the daemon bundle in `~/.iris/app/mc-runtime`, and gives it the scoped
`~/.iris/secrets/mc-harness.kubeconfig`. Seatbelt denies the sandbox those secrets
and the daemon's socket in `~/.toolkit/mc`.

`bun run issue:mc-kubeconfig` installs or renews that kubeconfig. The wiki how-to
"Operate The Storm with the agent harness" has the setup and revocation steps.
