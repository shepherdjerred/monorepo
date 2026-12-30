const HOMELAB_VAULT_REF = "op://v64ocnykdqju4ui6j6pua56xw4";
const HOMEASSISTANT_OP_ITEM = "42fn7x3zaemfenz35en27thw5u";

export const HA_CREDENTIALS = {
  HA_TOKEN: {
    description: "Home Assistant long-lived API access token",
    source: {
      kind: "op" as const,
      ref: `${HOMELAB_VAULT_REF}/${HOMEASSISTANT_OP_ITEM}/HOMEASSISTANT_TOKEN`,
    },
  },
};
