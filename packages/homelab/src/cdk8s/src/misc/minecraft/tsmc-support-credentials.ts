import type { Chart } from "cdk8s";
import { SUPPORT_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

export const tsmcSupportItems = {
  intake: "vcl44qdpnx5h7ovfxr7utg5hcq",
  import: "c5xuaumjzjehkydup7w6ybe5c4",
  erase: "k22yhy5meaog23bjbx6uq5kaci",
  staff: "oe5ttm5hvywcejeo7crqimfahi",
} as const;

const paperCredentials = {
  intake: "TSMC_SUPPORT_INTAKE_TOKEN",
  staff: "TSMC_SUPPORT_STAFF_TOKEN",
  erase: "TSMC_SUPPORT_ERASE_TOKEN",
} as const;
const paperOperations = ["intake", "staff", "erase"] as const;

function paperSecret(operation: (typeof paperOperations)[number]) {
  return `minecraft-tsmc-support-${operation}`;
}

export function createTsmcPaperSupportSecrets(chart: Chart, namespace: string) {
  for (const operation of paperOperations) {
    const name = paperSecret(operation);
    onePasswordSecret(chart, `${name}-1p`, tsmcSupportItems[operation], {
      name,
      namespace,
    });
  }
}

export function tsmcPaperSupportEnv() {
  return {
    TSMC_SUPPORT_ORIGIN: SUPPORT_ENDPOINT.url,
    ...Object.fromEntries(
      paperOperations.map((operation) => [
        paperCredentials[operation],
        {
          valueFrom: {
            secretKeyRef: { name: paperSecret(operation), key: "password" },
          },
        },
      ]),
    ),
  };
}
