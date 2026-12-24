# Repository check data

Root checks read the files in this directory. The wiki page
`packages/docs/wiki/src/content/docs/explanation/architecture-enforcement.md`
explains each one.

- `system-budgets.json`: never edit the numbers by hand. Run
  `bun run check-system-budgets -- --write <workspace>`, then set `reason`.
- `single-owners.json`: `bun run check-single-owners --write` only lowers
  counts. A new or raised entry is written by hand with its own `reason`.
- `large-changes/<branch-name>.json`: added by the one change it covers, which
  also deletes any other file there. `bun run check-large-change -- --json`
  prints the numbers.

## Code Review Rules

The checks prove that a reason exists, not that it is good. When a pull request
raises a number, thaws a row, adds an entry or adds a declaration in
`system-budgets.json`, `single-owners.json` or `large-changes/*.json`, look for
the answers to three questions in the `reason` or `whyNotSplit` text and in the
pull request body:

1. Which requirement needs this?
2. Which existing module already does the same job, and why is it not used?
3. What is deleted in exchange? "Nothing" is an answer if it says why.

Report a P1 finding that names the unanswered question when an answer is
missing, only restates the diff, or is contradicted by the diff. Lowered numbers
and removed entries need no answers.

Also report P1 for:

- `system-budgets.json`: a row that goes from `frozen` to `growing`, or a raised
  `frozen` row, when nothing is deleted.
- `single-owners.json`: a new or raised entry whose `reason` does not say why
  this file cannot use the owner module.
- `large-changes/*.json`: a `whyNotSplit` that names no concrete coupling, or a
  diff with a part that could land alone; a `notRun` reason for a check that
  covers files in the diff; a `result` that reports a failure without a cause.
