---
name: local-device-sync
description: >
  This skill should be used when a local change likely applies to more than
  one of Jerred's devices — dotfiles in either source, Herdr, Brim, toolkit
  local installs, shell or coding-agent config, or a local app or config —
  and when Jerred says "merge" for such a change, or asks to roll out,
  install everywhere, sync devices, or keep environments up to date.
---

# Local device sync

Keep MacBook, Windows, Karpathy, and Jobs on the same local state. Do not
wait for Jerred to ask for each device, and do not leave a device for a
later manual update.

## Devices

| Device   | Tailnet name | Source or path                          |
| -------- | ------------ | --------------------------------------- |
| MacBook  | `macbook`    | `packages/dotfiles`                     |
| Windows  | `desktop`    | `packages/dotfiles-windows`             |
| Karpathy | `karpathy`   | `packages/dotfiles`, `agent-host`       |
| Jobs     | `jobs`       | `packages/dotfiles`, `assistant-host`   |

Reach a remote device on its existing route, such as `ssh <tailnet name>`
or its Herdr fleet lane. If no route works, that device is a named gap.
It does not block the merge.

## Does this change count?

It counts when the same install or config likely belongs on two or more
devices. It does not count for a hosted service, for config that is only
for one device, or for a secret value. When you are not sure, say why you
think it counts and ask with the local result.

## Flow

1. **Keep the repo as source of truth.** Edit dotfiles, Herdr mods, and scripts
   under `packages/dotfiles` (or `packages/dotfiles-windows`) in your worktree
   — never edit live files in `~/.config/` or `~/bin/` directly as the source.
2. **Preview on the current device from your worktree** so Jerred can see live
   UI/behavior changes before merge:
   - Dotfiles / Herdr mods: `chezmoi --source <worktree>/packages/dotfiles apply <exact-paths>`
     (preview with `chezmoi --source <worktree>/packages/dotfiles diff <exact-paths>` first;
     do not retarget `~/.config/chezmoi` permanently to a worktree, and note that a
     later `chezmoi apply` from `main` will revert previewed files until merged).
   - `toolkit` / Brim: `bun run --cwd <worktree>/packages/toolkit install:local`.
   - Run the changed thing's own smoke check (e.g., `herdr-app check` + `herdr-app shot`,
     or version/help/status), show Jerred the result, and ask if it is OK.
3. Make the PR by the repo's normal branch and PR rules.
4. When Jerred says "merge", apply the change on every other device it
   fits (after merging, pull `main` on each device so `chezmoi` and `toolkit`
   build from merged `main`). Use the table below.
5. Verify each device, and record one line per device: done, not a fit,
   or failed with the exact error. A failed or offline device does not
   block the merge, but you must name it in the PR and in your report.

## Apply on each device

Preview before you apply, and preserve local changes on that device.
Never use `chezmoi apply --force` on a conflict, and never overwrite an
uncommitted edit. Stop on that device and report it instead.

| Change kind         | On macOS and Linux devices                       | On Windows                                  |
| ------------------- | ------------------------------------------------ | ------------------------------------------- |
| Dotfiles            | `chezmoi update --init`, then `chezmoi diff`     | Its own chezmoi update for `dotfiles-windows` |
| Full device update  | `~/bin/update.ts`                                | `~/bin/update_windows.ts` where present     |
| `toolkit` or Brim   | In its monorepo checkout: `bun run install:local` in `packages/toolkit` | Same, which builds `brim.exe` |
| Herdr or agent conf | The dotfiles update above, then start a new managed agent session so it picks up the new settings | Same |

Use the full device update only when the change needs package upkeep
too. A plain dotfiles change needs only the chezmoi update. After a
`toolkit` or dotfiles update on a device, a new agent session may be
needed before the new launch settings show up. `install:local` restarts the
device's agent reporter itself; if it prints a restart failure, report that
device as failed.

## CI for local-only changes

Local install plus the smoke check is the main proof. Do not wait for
full Woodpecker CI, the extended tier, or e2e only for a local-only
change, and name the skipped CI in the PR `Verification` section. If
the change also touches shared or hosted code, run the normal CI for
that part and say which part it covers.

## Report

End with one short table or list with every device named, even when it
was not a fit. Never write "synced everywhere" when a device failed or
was not tried.
