import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** A layer that imports no other layer. */
function leaf(layer: string, comment: string) {
  return {
    name: `${layer.replace("lib/", "")}-imports-nothing-of-ours`,
    comment,
    from: layer,
    to: everythingExcept(layer),
  };
}

/**
 * What each layer may import. `owners.ts` says who may import the modules that
 * write to Monarch or call a model, so a layer allowed here may still be closed
 * to all but a few of its importers.
 */
export const boundaries = [
  {
    name: "monarch-client-does-not-depend-on-the-pipeline",
    comment:
      "`lib/monarch/` is the Monarch Money API client: fetching transactions and categories and " +
      "writing changes back. It is called by the pipeline and knows nothing about " +
      "classification, enrichment or any particular merchant, which is what lets it be " +
      "exercised on its own against the live API.",
    from: "lib/monarch",
    to: everythingExcept("lib/monarch", "lib/logger"),
  },
  {
    name: "classifier-decides-from-what-it-is-given",
    comment:
      "The tiers turn enriched transactions into proposed changes. They do not fetch merchant " +
      "data, verify, print or apply: the entry point does that with what they return.",
    from: "lib/classifier",
    to: everythingExcept(
      "lib/classifier",
      "lib/enrichment",
      "lib/knowledge",
      "lib/logger",
      "lib/monarch",
      "lib/usage",
    ),
  },
  {
    name: "enrichment-gathers-facts",
    comment:
      "Enrichment runs the vendors and records what they found. It does not verify, display or " +
      "apply changes, so a notes-only run cannot reach the steps that change a category.",
    from: "lib/enrichment",
    to: everythingExcept(
      "lib/enrichment",
      "lib/amazon",
      "lib/apple",
      "lib/brokerage",
      "lib/classifier",
      "lib/conservice",
      "lib/config",
      "lib/costco",
      "lib/equity",
      "lib/finance-vault",
      "lib/knowledge",
      "lib/loan",
      "lib/logger",
      "lib/monarch",
      "lib/paystub",
      "lib/scl",
      "lib/usaa",
      "lib/venmo",
    ),
  },
  {
    name: "verification-only-checks-proposals",
    comment:
      "Verification and the transfer guard check proposed changes before anything is written. " +
      "They must not gather data, print or apply, or a check could change what it checks.",
    from: "lib/verification",
    to: everythingExcept(
      "lib/verification",
      "lib/classifier",
      "lib/enrichment",
      "lib/knowledge",
      "lib/logger",
      "lib/monarch",
    ),
  },
  {
    name: "knowledge-sits-below-the-pipeline",
    comment:
      "The merchant knowledge base is read by the tiers, enrichment and verification. It takes " +
      "the confidence type from `classifier/` and otherwise depends on none of them.",
    from: "lib/knowledge",
    to: everythingExcept(
      "lib/knowledge",
      "lib/classifier",
      "lib/logger",
      "lib/monarch",
    ),
  },
  {
    name: "mail-serves-vendors-without-knowing-them",
    comment:
      "`mail/` indexes and matches email for any vendor that reads receipts, so it must not " +
      "import one. The email judge takes the shared model access and the note prefix.",
    from: "lib/mail",
    to: everythingExcept(
      "lib/mail",
      "lib/classifier",
      "lib/enrichment",
      "lib/logger",
      "lib/monarch",
    ),
  },
  {
    name: "apply-only-writes-what-was-decided",
    comment:
      "The apply path writes the changes it is handed. Fetching or enriching here would let a " +
      "write depend on data that verification never saw.",
    from: "lib/apply",
    to: everythingExcept(
      "lib/apply",
      "lib/classifier",
      "lib/display",
      "lib/logger",
      "lib/monarch",
    ),
  },
  {
    name: "display-only-prints",
    comment:
      "Terminal output reads the results of a run. It takes their types and changes nothing.",
    from: "lib/display",
    to: everythingExcept(
      "lib/display",
      "lib/classifier",
      "lib/enrichment",
      "lib/knowledge",
      "lib/usage",
    ),
  },
  {
    name: "config-only-reads-settings",
    comment:
      "Every layer may be handed the configuration, so it can depend on none of them beyond " +
      "the vault paths its defaults come from.",
    from: "lib/config",
    to: everythingExcept("lib/config", "lib/finance-vault"),
  },
  {
    name: "sampling-only-selects-transactions",
    comment:
      "Sampling picks a subset of fetched transactions and nothing else.",
    from: "lib/sampling",
    to: everythingExcept("lib/sampling", "lib/logger", "lib/monarch"),
  },
  leaf("lib/csv", "Row splitting is shared by vendors and knows none of them."),
  leaf(
    "lib/pdf",
    "Text extraction is shared by vendors and scripts and knows none of them.",
  ),
  leaf("lib/finance-vault", "Vault paths are read by every layer above."),
  leaf("lib/logger", "Every layer logs, so the logger can depend on none."),
  leaf(
    "lib/purchase-item",
    "The item shape that isolated vendors share must not lead back to one.",
  ),
  leaf("lib/usage", "Token accounting is fed by the model calls it counts."),
] satisfies ArchitectureDefinition["boundaries"];
