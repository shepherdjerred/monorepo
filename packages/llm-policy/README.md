# llm-policy

The `llm-gateway` virtual keys and budgets that should exist, and the plan that
compares them with the live ones. Hub and toolkit import the same plan, so both
show the same drift. Nothing here makes a request.

| Import                                                       | Contents                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| `@shepherdjerred/llm-policy`                                 | `VIRTUAL_KEYS_DESIRED_STATE`, the validated declaration       |
| `@shepherdjerred/llm-policy/schema`                          | `VirtualKeysDesiredStateSchema` and its types                 |
| `@shepherdjerred/llm-policy/live`                            | Schemas for the gateway's key, budget and shared budget lists |
| `@shepherdjerred/llm-policy/plan`                            | `planVirtualKeys(desired, live)`                              |
| `@shepherdjerred/llm-policy/virtual-keys-desired-state.json` | The raw file                                                  |

## Changing a key

1. Edit `src/virtual-keys-desired-state.json`. `models` is a list of model IDs,
   or prefixes that end in `*`, or `"all"`. Limits are in US dollars per UTC day
   and month. `cutoverBlocker` says why the workload cannot use the key yet. The
   plan prints it, and it is never sent to the gateway.
2. Run `toolkit llm keys plan`. It only reads.
3. Run `toolkit llm keys reconcile`, or add `--only <name>` for one key.

Reconcile creates a key, sets its budgets, and then puts its secret in a new
1Password item. It never overwrites an item. If any of these steps fails, it
disables the key and says what to delete before the next attempt.

It does not re-enable a declared key that someone disabled, and it does not
delete anything. `reconcile --prune` prints the keys and budgets that are not
declared, with a code. `reconcile --prune --confirm <code>` deletes exactly that
list, and refuses if the list has changed.

A key has no effect until its workload reads it. A process reads one
`LLM_GATEWAY_API_KEY`, so workloads that share a process share a key today.
