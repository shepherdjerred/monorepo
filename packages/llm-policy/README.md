# llm-policy

The `llm-gateway` virtual keys and budgets that should exist, and the plan that
compares them with the live ones. Hub and toolkit import the same plan, so both
show the same drift.

Planning makes no request. `./gateway-admin` and `./virtual-keys` make the
changes, for `toolkit llm keys`, and need Bun. This package reads no secret
store: the caller passes in the admin token, the 1Password vault, and
`trustedOrigin`, the check that decides where the token may go. All three are
required, and requests go only to the origin that the check returns.

| Import                                                       | Contents                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| `@shepherdjerred/llm-policy`                                 | `VIRTUAL_KEYS_DESIRED_STATE`, the validated declaration       |
| `@shepherdjerred/llm-policy/schema`                          | `VirtualKeysDesiredStateSchema` and its types                 |
| `@shepherdjerred/llm-policy/live`                            | Schemas for the gateway's key, budget and shared budget lists |
| `@shepherdjerred/llm-policy/plan`                            | `planVirtualKeys(desired, live)`                              |
| `@shepherdjerred/llm-policy/gateway-admin`                   | `openGatewayAdmin`, a client for the gateway's admin API      |
| `@shepherdjerred/llm-policy/virtual-keys`                    | Reads the live keys, applies a plan, and prunes               |
| `@shepherdjerred/llm-policy/virtual-keys-format`             | `formatVirtualKeysPlan`, the plan as text                     |
| `@shepherdjerred/llm-policy/virtual-keys-desired-state.json` | The raw file                                                  |

## Changing a key

1. Edit `src/virtual-keys-desired-state.json`:
   - `models` lists model IDs, or prefixes that end in `*`, or `"all"`. Name the
     exact models when the code fixes them. Use a prefix only when a flag or an
     option can select any model of that provider.
   - Budgets are in US dollars per UTC day and month. They are what limits spend. A key
     may have only one of the two; the other period then has no limit.
     A key whose traffic nobody has measured yet gets at most a quarter of the
     shared hard limits that apply to it. Set its real limits after its first
     week of traffic.
   - `measuredPeak` is the busiest minute the gateway recorded, for the caller it
     names. `rpmLimit` and `tpmLimit` must be at least twice that, so that a rate
     limit never refuses normal traffic. It is `null` where nothing was measured.
     The current values come from 17 to 24 December 2026.
   - `cutoverBlocker` names a decision the key waits for. Reconcile neither
     creates nor changes a blocked key.
2. Run `toolkit llm keys plan`. It only reads.
3. Run `toolkit llm keys reconcile`, or add `--only <name>` for one key.

Reconcile creates a key, sets its budgets, and then puts its secret in a new
1Password item. It never overwrites an item. If a step fails after the create, it
disables the key and says what to delete before the next attempt. If the create's
own answer was lost, it disables only a key that the gateway's audit log
attributes to this run, and otherwise names what it found.

It also names each live declared key whose 1Password item does not exist, as a
run that was killed halfway leaves one. It does not repair that.

It does not re-enable a declared key that someone disabled, and it does not
delete anything. `reconcile --prune` prints the keys and budgets that are not
declared, with a code. `reconcile --prune --confirm <code>` deletes exactly that
list, and refuses if the list has changed.

`legacyKeys` names live keys that declared keys replace but that something may
still use. A plan lists them with the reason, and `--prune` never deletes them.
When traffic on one has stopped, remove its entry; the next prune then lists it.

A key has no effect until its workload reads it. A process reads one
`LLM_GATEWAY_API_KEY`, so workloads that share a process share a key today.
