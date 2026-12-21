const HOMELAB_VAULT_REF = "op://v64ocnykdqju4ui6j6pua56xw4";
const PINTEREST_ADS_ITEM = "pinterest-ads-api";

export const PINTEREST_CREDENTIALS = {
  PINTEREST_CLIENT_ID: {
    description: "Pinterest Ads API v5 OAuth App ID",
    source: {
      kind: "op" as const,
      ref: `${HOMELAB_VAULT_REF}/${PINTEREST_ADS_ITEM}/PINTEREST_CLIENT_ID`,
    },
  },
  PINTEREST_CLIENT_SECRET: {
    description: "Pinterest Ads API v5 OAuth App Secret",
    source: {
      kind: "op" as const,
      ref: `${HOMELAB_VAULT_REF}/${PINTEREST_ADS_ITEM}/PINTEREST_CLIENT_SECRET`,
    },
  },
  PINTEREST_REFRESH_TOKEN: {
    description:
      "Pinterest Ads API v5 continuous OAuth refresh token (full read/write scopes)",
    source: {
      kind: "op" as const,
      ref: `${HOMELAB_VAULT_REF}/${PINTEREST_ADS_ITEM}/PINTEREST_REFRESH_TOKEN`,
    },
  },
  PINTEREST_ACCESS_TOKEN: {
    description:
      "Pinterest Ads API v5 direct bearer access token (e.g. Production Limited portal token while trial access is pending)",
    source: {
      kind: "op" as const,
      ref: `${HOMELAB_VAULT_REF}/${PINTEREST_ADS_ITEM}/PINTEREST_ACCESS_TOKEN`,
    },
  },
};
