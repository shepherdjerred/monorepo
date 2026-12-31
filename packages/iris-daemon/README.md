# @shepherdjerred/iris-daemon

First-party personal assistant daemon for `jobs` combining `iris-brain` (control plane, FreeHand agent loop via `@shepherdjerred/llm-runtime`, Intelligent UI streaming compiler, Hono + tRPC + SSE API) and `iris-node` (macOS Seatbelt bash sandbox + AF_UNIX Approval Broker for `iris-cred` and `iris-send`).

## Live Minecraft access

`mc` runs `toolkit mc --target live` through the approval broker. Reads run
immediately, and every change to the server asks once per chat (`mc:live`). The
broker passes `MC_BRIDGE_TOKEN` from `~/.iris/secrets/env` to `mc` alone, points it
at the daemon bundle in `~/.iris/app/mc-runtime`, and gives it the scoped
`~/.iris/secrets/mc-harness.kubeconfig`. Seatbelt denies the sandbox those secrets
and the daemon's socket in `~/.toolkit/mc`.

`bun run issue:mc-kubeconfig` installs or renews that kubeconfig. The wiki how-to
"Operate The Storm with the agent harness" has the setup and revocation steps.
