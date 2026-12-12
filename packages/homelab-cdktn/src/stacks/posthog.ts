import type { Construct } from "constructs";
import { PosthogProvider } from "#generated/providers/posthog/provider/index.ts";
import { encryptStateAndPlans } from "#src/encryption.ts";
import { HomelabStack } from "#src/homelab-stack.ts";

const ORGANIZATION_ID = "019fe7f8-ecce-0000-adca-fe93618022c7";
const PROJECT_ID = "549883";

/**
 * Provider and encrypted state only. Every PostHog resource is gone so a
 * later apply destroys the objects still recorded in state. The stack stays
 * registered with Delivery for that apply. The key provider name stays
 * `posthog` because existing state names it.
 */
export class PosthogStack extends HomelabStack {
  constructor(scope: Construct) {
    super(scope, "posthog", {
      requiredVersion: ">= 1.12.0",
      providerConstraints: { posthog: "~> 1.0" },
    });
    encryptStateAndPlans(this, {
      variable: "state_passphrase",
      keyProvider: "posthog",
      method: "posthog",
      description:
        "Passphrase used to encrypt this stack's state and plan data.",
      errorMessage:
        "The PostHog state passphrase must contain at least 16 characters.",
    });

    // Provider and resource construct ids share one scope, so the provider
    // takes an id no resource name uses; its address is its type.
    new PosthogProvider(this, "posthog_provider", {
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
    });
  }
}
