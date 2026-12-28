import os from "node:os";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";

/**
 * `llm-gateway` registered credentials and non-secret bootstrap endpoints,
 * spread into the toolkit credential registry.
 */

export const HOMELAB_VAULT_ID = "v64ocnykdqju4ui6j6pua56xw4";
const HOMELAB_VAULT_REF = `op://${HOMELAB_VAULT_ID}`;

/** The `llm-gateway` reverse proxy as tailnet devices reach it. */
const LLM_GATEWAY_TAILNET_URL = "https://llm-gateway.tailnet-1a49.ts.net";

export const LLM_GATEWAY_CREDENTIALS = {
  LLM_GATEWAY_ADMIN_TOKEN: {
    description: "llm-gateway admin bearer token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/llm-gateway-admin-token/ADMIN_TOKEN`,
    },
  },
  LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN: {
    description: "llm-gateway token that can only post workstation heartbeats",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/llm-gateway-fleet-heartbeat/LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN`,
    },
  },
  LLM_GATEWAY_API_KEY: {
    description: "Developer virtual key for local LLM gateway callers",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/developer-llm-gateway/LLM_GATEWAY_API_KEY`,
    },
  },
  LLM_GATEWAY_URL: {
    description: "llm-gateway reverse proxy URL on the tailnet (not a secret)",
    source: { kind: "value", resolve: () => LLM_GATEWAY_TAILNET_URL },
  },
  LLM_GATEWAY_HOST: {
    description: "Machine ID sent to the LLM gateway as X-LLM-Host",
    source: { kind: "value", resolve: () => normalizeMachineId(os.hostname()) },
  },
} as const;
