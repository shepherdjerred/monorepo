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
| `@shepherdjerred/llm-policy/workloads`                       | The key names as a type, and each one's variable name         |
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
   - `rpmLimit` and `tpmLimit` must stay well above normal traffic. Compare them
     with recorded usage before you apply them.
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

## Giving a workload its key

A key has no effect until its workload reads it. A process that runs one
workload needs no code change: point its `LLM_GATEWAY_API_KEY` at the key's item.

A process that runs several reads one key per workload that has moved:

- `LLM_GATEWAY_WORKLOADS` lists those workloads, separated by commas.
- `LLM_GATEWAY_API_KEY_<NAME>` holds each one's key. `<NAME>` is the key name in
  upper case with underscores (`gatewayKeyVariable` in `./workloads`).
- Every other workload keeps using `LLM_GATEWAY_API_KEY`. Once the last one has
  moved, remove that variable; a call that names no workload then fails.

In the manifests, add `llmWorkloadKeyEnvVars(chart, [...])` after
`llmGatewayEnvVars`. It writes both variables and refuses a workload that still
has a `cutoverBlocker`.

The process checks the list at startup and stops if a name is unknown, empty or
repeated, if a listed key is missing, or if a key is not listed. It then takes
the keys out of its environment, so child processes do not inherit them. A child
that calls models gets its own workload's key as `LLM_GATEWAY_API_KEY`.

On Linux, `/proc` still shows the values that a process started with. A process
that runs agents or other untrusted code must also close that route. The
Temporal worker does so in `packages/temporal/src/lib/worker-environment/guard.ts`,
and does not start if a child can still read a key.

Give the Temporal Scout and repo workers one key each for now. Both run
untrusted code as the worker's own user: the Scout season refresh agent has no
sandbox, and the repo worker builds updated dependencies outside one. A process
that such a job leaves behind can read the key that a later child receives.
`llmWorkloadKeyEnvVars` refuses the workloads of both.

## Settings that a key limits

Once a workload uses its own key, the gateway answers 403 for a model that the
key does not allow. The error names the workload and the model, and nothing retries it or
tries another key. These settings can name any model, but their keys allow only
`gpt-*`. Change the key here first if you want a Claude or Gemini model:

| Setting                                              | Key                                                    |
| ---------------------------------------------------- | ------------------------------------------------------ |
| Flags `scout-explore-model`, `scout-report-ai-model` | `scout-prod-text`, `scout-beta-text`                   |
| Flag `the-storm-promotion-settings` (`model`)        | `temporal-storm-promotion`, `temporal-reddit-outreach` |
| Agent task input `model`                             | `temporal-agent-task`                                  |
| `monarch --model`                                    | `monarch`                                              |
| `pr:fleet --model`                                   | `pr-fleet`                                             |

Every other key lists the exact models its code names, so changing a model in
the code means changing the key too.
