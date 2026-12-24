import rawDesiredState from "./virtual-keys-desired-state.json" with { type: "json" };
import {
  VirtualKeysDesiredStateSchema,
  type VirtualKeysDesiredState,
} from "./schema.ts";

/** The committed declaration, validated when this module loads. */
export const VIRTUAL_KEYS_DESIRED_STATE: VirtualKeysDesiredState =
  VirtualKeysDesiredStateSchema.parse(rawDesiredState);
