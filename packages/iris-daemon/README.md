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

On the tailnet, the Mac is meant to run as `tag:assistant`, which reaches web
services and the Kubernetes API and can't SSH anywhere. A tagged Mac has no
Tailscale login, so `~/.iris/secrets/env` holds `FEEDS_ASSISTANT_TOKEN` and
`ARTIFACTS_ASSISTANT_TOKEN`. Commands can see only the Artifacts one, which
publishes and answers comments as Iris.

A command can reach another homelab site only after you approve that site for its
chat (`src/node/sandbox/site-access.ts`). The proxy knows the chat from the
command's token. Only HTTPS to another machine on the tailnet qualifies: SSH, the
home network and this Mac's own sites never do. Once lasts for one command.

Known limits: a command can send anything it can read to the public internet, and
`<(...)` fails with Apple's own tools.

## The guard holds the other credentials

`iris-guard` (`src/guard/`) runs as its own macOS user, `_irisguard`, and holds
the Minecraft, Discord, forum and Home Assistant credentials. Iris's daemon sends
it a command; the guard judges it with the same gates and asks the vault itself
whether it was approved. So even code that gets out of the sandbox can't read
those credentials or approve its own commands.

It runs only the subcommands in `src/guard/policy.ts`. Never add one that loads
code or a scene from a path, such as `mc playtest`: a file Iris wrote would run
with the guard's credentials. Each command runs in an empty folder, and the daemon
saves what it downloads.

Until the guard is installed, Iris runs these tools itself with its own copy.

| Task                   | Command on `jobs`                                                       |
| ---------------------- | ----------------------------------------------------------------------- |
| Install, once          | `sudo bash ~/.iris/app/install-iris-guard.sh`                           |
| Replace one credential | `sudo bash ~/.iris/app/install-iris-guard.sh set DISCORD_ME_USER_TOKEN` |
| Update                 | Deploy, then approve "Update the Iris guard" in Iris                    |

The installer moves the credentials out of `~/.iris/secrets` only after the guard
is healthy. A deploy stages a new guard only when its code changed, and the vault
installs it only after a passkey approves its exact SHA-256.

## Approvals in the vault

`iris-vault` runs as root and stores what Iris asks for and what you allowed
(`src/vault/store-permissions.ts`). A request is a **task**: a title and a list of
actions, logins and cards. One passkey approval covers the list and nothing else.

| Choice             | Covers                               | Lasts              |
| ------------------ | ------------------------------------ | ------------------ |
| Once               | Each listed action, one time         | 2 hours, if unused |
| This chat          | The same kind of action in this chat | 30 days            |
| All chats, 30 days | The same kind of action              | 30 days            |
| Always             | The same kind of action              | Until turned off   |

Cards, addresses and actions marked `onceOnly` always use **Once**. The passkey
signs the exact task and choice, and the vault checks the signature itself. The
daemon passes the answer along but cannot approve anything. Without a vault, or with
one too old for tasks, everything that needs approval is refused.

`iris-approve` asks for a whole task before Iris starts it. A command that runs
without it asks by itself. Either way the daemon hashes the exact command and the
files it names, so a changed command asks again.

| Never asks                                 | Asks                                                    | Asks every time (`onceOnly`)                                             |
| ------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------ |
| Reads, research and everyday home controls | TSMC moderation and messages, Discord, forum            | Cards and addresses                                                      |
| New notes and additions to notes           | Website logins, and iMessage or email per recipient     | TSMC console, permissions, WorldEdit and restores                        |
| Tracker changes that are easy to undo      | Replacing a note (a copy goes to `~/.iris/note-copies`) | Locks, alarms and doors, deleting Tracker issues, 1Password in a command |

Each gate decides this in `classify`: `src/node/gates/`, `src/node/ha-gate.ts` and
`src/node/tracker-gate.ts`. Heartbeat runs can't ask and can't use an earlier
approval.

## Live Minecraft access

`mc` runs `toolkit mc --target live` through the approval broker. Reads run
immediately, and `src/node/gates/mc-scope.ts` sorts changes into moderation, messages,
everyday commands, and everything else, which asks every time. Until the guard
holds the credentials, the broker passes `MC_BRIDGE_TOKEN` from `~/.iris/secrets/env` to `mc` alone, points it
at the daemon bundle in `~/.iris/app/mc-runtime`, and gives it the scoped
`~/.iris/secrets/mc-harness.kubeconfig`. Seatbelt denies the sandbox those secrets
and the daemon's socket in `~/.toolkit/mc`.

`bun run issue:mc-kubeconfig` installs or renews that kubeconfig. The wiki how-to
"Operate The Storm with the agent harness" has the setup and revocation steps.

## Native iOS API

Use URLSession through Tailscale Serve. The daemon requires an operator listed in
`IRIS_OPERATOR_LOGINS` and rejects browser-originated writes. Only the synthetic
fixture server allows local sharing without an operator. Errors return a JSON
`error` string.

| Route                                                         | Request and response                                                                                                                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/ios/destinations`                                   | Returns `sessions` with `id`, `title` and nullable `activeStreamId` for Home and unarchived topics.                                                                                                      |
| `POST /api/ios/share`                                         | Send multipart `shareId` (UUID), `destination` (`new` or session ID), `text` (up to 1 MiB), optional repeated `files` (50 MiB each, 100 MiB combined) and optional `steerStreamId`. Returns `sessionId`. |
| `POST /api/ios/push/register`                                 | Send JSON `installationId` (UUID), hex `token` and `environment` (`sandbox` or `production`). Replaces the previous token for the installation.                                                          |
| `POST /api/ios/push/test` and `POST /api/ios/push/unregister` | Send JSON `installationId` to test or remove just that device. All three push endpoints return `{"ok":true}` on success.                                                                                 |

Retry the same share with the same UUID and content. A changed request with
an accepted UUID returns HTTP 409. An active conversation also returns 409
unless the user chose to steer its current stream. Refresh destinations before
retrying a stale selection.

The daemon reads `keyId`, `teamId` and `privateKeyPem` for the `red.sjer.iris`
topic from `secrets/apns.json` under the Iris home directory on demand.
Without this file, registration returns HTTP 503 and other Iris features keep
working. Device registrations live in `secrets/apns.sqlite`. Backups omit
both files and retain share receipts alongside chats in `index.sqlite`.

APNs receives generic alerts, a badge, `sessionId` and `kind` for
approvals, questions, plan reviews, actionable heartbeats and replies taking
at least 15 seconds. Session titles and conversation excerpts stay out of APNs.

Configure the operator's Tailscale login in `IRIS_OPERATOR_LOGINS` in the
private `~/.iris/secrets/env` on `jobs` before deploying. The service binds to
loopback and relies on Tailscale Serve to supply the verified identity header.
After the Apple portal stack creates or rotates the Iris APNs key, run
`bun run --cwd packages/iris-daemon provision:apns` on the deployment Mac.
It validates the key and streams the JSON over SSH into a private file on
`jobs`. The app and Xcode Cloud never receive the provider key.
