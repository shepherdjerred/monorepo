---
title: Operate The Storm with the agent harness
description: Point toolkit mc at live minecraft-tsmc to run guarded commands, builds and undos, with every write journaled.
---

Use `--target live` when an agent should change the real server: promote a
build, run a console command, or move an actor. The harness reaches tsmc's
MCBridge through a `kubectl port-forward` as the `mc-sandbox:mc-harness`
ServiceAccount. Every live write needs a reason, passes a guard and is journaled.
The "Live minecraft-tsmc" section of the
[mc-harness README](https://github.com/shepherdjerred/monorepo/blob/main/packages/mc-harness/README.md#live-minecraft-tsmc) explains
how the guard decides.

Before you start, you need:

- the `admin@torvalds` kube context (or `MC_KUBE_CONTEXT`), which can
  impersonate `mc-sandbox:mc-harness`;
- the homelab release that grants that ServiceAccount read access to
  `minecraft-tsmc` and port-forward to `minecraft-tsmc-0`;
- a tsmc image with MCBridge on port 25580, which reads `MC_BRIDGE_TOKEN` from
  the `storm-brain` 1Password item.

1. Check the harness identity:

   ```bash
   AS=--as=system:serviceaccount:mc-sandbox:mc-harness
   kubectl --context admin@torvalds -n minecraft-tsmc $AS auth can-i get statefulset/minecraft-tsmc
   kubectl --context admin@torvalds -n minecraft-tsmc $AS auth can-i get pod/minecraft-tsmc-0
   kubectl --context admin@torvalds -n minecraft-tsmc $AS auth can-i create pod/minecraft-tsmc-0 --subresource=portforward
   kubectl --context admin@torvalds -n minecraft-tsmc $AS auth can-i patch statefulset/minecraft-tsmc
   ```

   The first three must print `yes` and the last `no`: the harness can never
   change replicas or annotations.

2. Stop any daemon that was started for sandbox work:

   ```bash
   toolkit mc daemon stop
   ```

   The first live command then starts a daemon with the bridge token, which
   toolkit reads from the `storm-brain` 1Password item through its registered
   credentials. The token stays in the daemon's environment. The harness never
   prints, logs or journals it, and the daemon gets no other vault access.

3. Check the server:

   ```bash
   toolkit mc live status
   ```

   It refuses while tsmc is offline (scaled to zero for maintenance or a brief
   update restart) or not ready. The server otherwise runs at one replica around
   the clock. The harness never changes replicas or router annotations.

4. After the live guard accepts the target, run reads and writes with
   `--target live`. Writes need `--reason`:

   ```bash
   toolkit mc cmd --target live list
   toolkit mc cmd --target live --reason "daylight for screenshots" time set noon
   toolkit mc build promote ./builds/gazebo --target live --reason "gazebo for the spawn garden"
   ```

   Run `build promote` once without `--confirm` to see the plan, then again
   with the printed hash.

5. Undo a write by its journal id. Undo restores the snapshot taken before the
   write, newest first:

   ```bash
   toolkit mc live journal --since 1d
   toolkit mc live undo lj-mf3k2a-1b2c3d --reason "owner preferred the old path"
   ```

   For a promoted build, `toolkit mc build undo <apply-id> --reason "<why>"`
   also works.

## What the guard asks for

| Write                                                                       | Tier | Needs                                    |
| --------------------------------------------------------------------------- | ---- | ---------------------------------------- |
| Console command, actor move, spawn or chat                                  | 0    | `--reason`                               |
| WorldEdit, paste, snapshot restore, actor `break`/`place`/`use`             | 1    | `--reason`; the box is snapshotted first |
| Region over 1,000,000 blocks                                                | 2    | `--reason`                               |
| `stop`, `kill`, `op`, `whitelist off`, `co rollback`, `//regen` and similar | 2    | also `--confirm-dangerous`               |

The guard refuses outright:

- console block commands such as `fill`, `setblock` and `clone` (use `we` or
  `paste` so the change can be undone);
- any world outside `mcLiveWorlds`;
- regions over the snapshot limit;
- any write while a human player stands inside the box;
- block writes intersecting a protected region (`mcLiveProtectedRegions`, by
  default the Zombies settlement in `world`, x 1712-1871, z 2128-2287) unless
  you pass `--allow-protected`.

A human within 32 blocks needs `--allow-players`. Citizens NPCs never count.
WorldEdit shapes that reach beyond the selection, such as `//sphere`, need
`--affects x1,y1,z1:x2,y2,z2`.

Scheduled Velero backups cover the world volume. The harness does not take
its own backup, and a tier-2 write does not wait for one. Dangerous commands
still need `--confirm-dangerous`.

Set `mcLiveWrites = false` in `~/.toolkit/config.toml` to refuse every live
write. `mcLiveWorlds`, `mcLiveMaxRegionVolume`, `mcLiveNearPlayerRadius` and
`mcLiveProtectedRegions` tune the other limits.

## Give the Iris host its own access

Iris runs `mc --target live` on `jobs`, which has no checkout, Docker or admin
kubeconfig. [`deploy:jobs`](https://github.com/shepherdjerred/monorepo/blob/main/packages/iris-daemon/scripts/deploy-jobs.ts)
installs a bundled daemon that serves live tsmc only.
The host authenticates as `mc-sandbox:mc-harness` with an expiring token instead
of impersonating it.

You need the `admin@torvalds` context, SSH to `jobs`, and the homelab release
that contains the `mc-harness-remote-token-anchor` Secret.

1. Install `kubectl` on `jobs`. The assistant-host Brewfile lists it, so apply
   the dotfiles there and install what they list:

   ```bash
   chezmoi apply
   brew bundle --file="$HOME/.Brewfile"
   ```

2. Deploy Iris:

   ```bash
   bun run --cwd packages/iris-daemon deploy:jobs
   ```

3. Issue the kubeconfig. The script writes it to
   `~/.iris/secrets/mc-harness.kubeconfig`, checks the identity from `jobs`, and
   prints only the account and expiry:

   ```bash
   bun run --cwd packages/iris-daemon issue:mc-kubeconfig
   ```

   The token lasts 30 days. Use `--days` for up to 90, and run the command again
   to renew it.

4. Copy the bridge token from 1Password into Iris's secrets without showing it.
   If the token cannot be read, the existing file is left as it was:

   ```bash
   toolkit run --env MC_BRIDGE_TOKEN -- sh -c 'printf "MC_BRIDGE_TOKEN=%s\n" "$MC_BRIDGE_TOKEN"' |
     ssh jobs "sh -c 'umask 077; f=\$HOME/.iris/secrets/env; line=\$(cat); case \$line in MC_BRIDGE_TOKEN=?*) { grep -v ^MC_BRIDGE_TOKEN= \$f; printf \"%s\\n\" \"\$line\"; } > \$f.new && mv \$f.new \$f;; *) echo no token received >&2; exit 1;; esac'"
   ```

5. Ask Iris to run `mc live status`. It must report `usable` without asking for
   approval.

If `iris-guard` is installed on `jobs`, it holds both credentials and Iris has
neither. Skip step 4 and hand them over instead. The installer moves the new
kubeconfig into the guard, and the second command asks for the bridge token
without showing it:

```bash
ssh -t jobs "sudo bash ~/.iris/app/install-iris-guard.sh"
ssh -t jobs "sudo bash ~/.iris/app/install-iris-guard.sh set MC_BRIDGE_TOKEN"
```

To revoke access before the token expires, delete the Secret it is bound to:

```bash
kubectl --context admin@torvalds -n mc-sandbox delete secret mc-harness-remote-token-anchor
```

Sync the `mc-sandbox` ArgoCD application to recreate the Secret before you issue
another token.

The token can exec into the tsmc pod, so treat the file as access to the live
server. Seatbelt hides it, the bridge token and the daemon's socket from Iris's
own shell. Iris reaches tsmc only through its approval broker.

## If a live call fails

- **`Unauthorized` on the Iris host:** the kubeconfig token expired or was
  revoked. Issue it again.

- **412 with a start hint, or "the daemon has no bridge token":** the daemon
  was started for sandbox work. Run `toolkit mc daemon stop`, then retry the
  live command.
- **409 offline:** the server is stopped for maintenance or a brief update restart; wait for it to return.
- **502 bridge health check:** the running image predates MCBridge or the token
  does not match `storm-brain`.
- **403 `live write refused`:** the message names the missing flag or the player
  in the way.

## Related

- [Run a Minecraft sandbox in the cluster](/how-to/run-a-minecraft-sandbox-in-the-cluster/) to rehearse a change first
- [Prepare The Storm RCON access](/how-to/prepare-the-storm-companion-rcon/) for the other 1Password-backed server credential
