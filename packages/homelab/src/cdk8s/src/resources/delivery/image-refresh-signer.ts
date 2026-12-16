import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import type { DeliveryActivation } from "./activation.ts";

/** Only the Delivery API receives the image-refresh attestation signing key. */
export function deliveryImageRefreshSignerEnvironment(
  chart: Chart,
  activation: DeliveryActivation,
): Record<string, EnvValue> {
  if (activation.imageRefreshSignerItemId === undefined) return {};
  const item = onePasswordSecret(
    chart,
    "image-refresh-signer",
    activation.imageRefreshSignerItemId,
  );
  return {
    DELIVERY_IMAGE_REFRESH_SIGNING_KEY: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "image-refresh-signer-secret",
        item.name,
      ),
      key: "DELIVERY_IMAGE_REFRESH_SIGNING_KEY",
    }),
  };
}

/** A dedicated Docker Hub pull-only identity; never mount the publisher token here. */
export function deliveryImageRefreshRegistryReaderEnvironment(
  chart: Chart,
  activation: DeliveryActivation,
): Record<string, EnvValue> {
  if (activation.imageRefreshRegistryReaderItemId === undefined) return {};
  const item = onePasswordSecret(
    chart,
    "image-refresh-registry-reader",
    activation.imageRefreshRegistryReaderItemId,
  );
  const secret = Secret.fromSecretName(
    chart,
    "image-refresh-registry-reader-secret",
    item.name,
  );
  return {
    DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME: EnvValue.fromSecretValue({
      secret,
      key: "DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME",
    }),
    DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN",
    }),
  };
}
