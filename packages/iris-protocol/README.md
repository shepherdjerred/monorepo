# @shepherdjerred/iris-protocol

Shared, language-neutral Zod 4 wire contracts for **Iris**:

- `./messages`: canonical `IrisMessage` and Swift-friendly discriminated `parts[]`
- `./events`: append-only monotonic `StreamEvent` protocol (`?afterSeq=N`, `step_reset`, CAS `run_aborted`)
- `./ui-nodes`: platform-neutral Intelligent UI `UiNode` tree and host actions
- `./sessions`: session metadata, Fast/Deep model profiles, and mutation inputs
- `./approvals`: Approval Broker requests, decisions, policy rules, and AF_UNIX wire contracts
- `./reducer`: pure, idempotent `applyStreamEvent`, `reconcileMessage`, and branch resolution
