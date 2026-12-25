import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";

/**
 * Who may import the modules that write to Monarch or call a model. A file
 * added anywhere else in `src/` is refused without being listed. The files in
 * `scripts/` are outside the source root, so these rules do not reach them.
 */
export const owners = [
  {
    name: "index-is-the-entry-point",
    comment:
      "Importing `index.ts` starts a run, so it is run and never imported.",
    module: "index",
  },
  {
    name: "apply-belongs-to-the-entry-point",
    comment:
      "Applying changes writes to the account. Only the entry point decides to, after " +
      "verification, the transfer guard and the operator's confirmation.",
    module: "lib/apply",
    allowedFrom: ["index"],
  },
  {
    name: "note-writer-belongs-to-the-entry-point",
    comment:
      "`enrichment/notes` writes notes to the account. Only the entry point starts that.",
    module: "lib/enrichment/notes",
    allowedFrom: ["index"],
  },
  {
    name: "pipeline-is-run-by-the-entry-point",
    comment:
      "The pipeline runs every vendor. Classification and verification take its result, not " +
      "the pipeline. The display takes its statistics type.",
    module: "lib/enrichment/pipeline",
    allowedFrom: ["index", "lib/display"],
    tests: "exempt",
  },
  {
    name: "monarch-client-is-for-the-apply-path",
    comment:
      "The client can change categories, splits and notes. Vendors, the tiers and " +
      "verification take transaction types from `monarch/types` and return proposals.",
    module: "lib/monarch/client",
    allowedFrom: ["index", "lib/apply", "lib/enrichment/notes"],
    tests: "exempt",
  },
  {
    name: "monarch-mutations-go-through-the-client",
    comment:
      "`monarch/api` holds the raw mutations. The client throttles, retries and checks them.",
    module: "lib/monarch/api",
    allowedFrom: ["lib/monarch/client"],
  },
  {
    name: "monarch-graphql-goes-through-the-api",
    comment:
      "`gqlRequest` sends any query or mutation with the session. Only the typed operations " +
      "in `monarch/api` use it.",
    module: "lib/monarch/graphql",
    allowedFrom: ["lib/monarch/api"],
  },
  {
    name: "model-is-called-by-the-tiers-and-judge",
    comment:
      "A model call costs money and sends financial data to a provider. Vendors state facts, " +
      "and verification and the model-free modes must not call one.",
    module: "lib/classifier/llm",
    allowedFrom: [
      "index",
      "lib/classifier/tier2",
      "lib/classifier/tier3",
      "lib/mail/match",
    ],
    tests: "exempt",
  },
  {
    name: "email-judge-is-run-by-scripts",
    comment:
      "`mail/match` calls a model on email text. Vendors read the index and parser only; " +
      "`scripts/match-emails.ts` runs the judge.",
    module: "lib/mail/match",
  },
] satisfies ArchitectureDefinition["owners"];
