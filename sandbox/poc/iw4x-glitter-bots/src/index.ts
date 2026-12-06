import {
  startChatBridge,
  type ChatBridgeConfig,
  type ChatBridgeHandle,
} from "./chat-bridge.ts";
import {
  generateModArtifacts,
  type GeneratedModArtifacts,
} from "./generate-gsc.ts";
import { ALL_PERSONAS, PAIR_BANTER } from "./personas.ts";

/** Generates the complete Glitter Boys IW4x mod artifacts from the built-in persona catalog. */
export function buildGlitterMod(): GeneratedModArtifacts {
  return generateModArtifacts(ALL_PERSONAS, PAIR_BANTER);
}

/** Starts the Phase 2 live LLM chat bridge using the built-in Glitter Boys personas. */
export async function startGlitterChatBridge(
  config: Omit<ChatBridgeConfig, "personas">,
): Promise<ChatBridgeHandle> {
  return startChatBridge({
    ...config,
    personas: ALL_PERSONAS,
  });
}
