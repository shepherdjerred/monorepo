---
name: support
description: Triage a product support case, draft an operator-reviewed reply, or suggest an existing Tracker link using toolkit support.
---

# Work a Support case

1. Run `toolkit support whoami --json` to check granted products and actions.
2. Use `toolkit support list --product scout --state needs-reply --json`
   to find cases. Read one with `toolkit support view SUP-429 --json`.
3. Claim or classify the case with its current revision. Reading a case or
   claiming it leaves the reply obligation in place.
4. For a product question, check the deployed revision's docs, code and tests.
   Preserve the case's visibility. Use a generic topic when the requester or
   message fields are unavailable, and ask the operator for clarification
   when the code cannot establish an answer.
5. Save a draft and its sources for human review. Keep the draft body suitable
   for the requester and keep repository evidence in the separate evidence file.

```sh
toolkit support claim SUP-429 --expected-revision 7 --request-id claim-429 --json
toolkit support draft SUP-429 --body-file reply.md --topic "Split ranked and ARAM notifications" \
  --evidence-file sources.json --expected-revision 8 --request-id draft-429 --json
```

Each source entry has `path`, `revision`, and optional `summary` in a JSON
array. Use the revision returned by the previous change. After a timeout,
reuse the same request ID with the same payload. After a conflict, read
the case and decide whether to propose the change again.

Use `toolkit support suggest-link SUP-429 AI-2461` with the current revision
and a new request ID to propose an existing Tracker issue. Preserve requester
data inside Support. Only the operator approves and sends customer messages
or creates Tracker work through Support. Never create a GitHub issue.
