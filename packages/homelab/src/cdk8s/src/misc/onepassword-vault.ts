/**
 * 1Password vault configuration for Kubernetes secrets.
 * The vault ID and item path builder are separated to avoid
 * false positive secret detection by ESLint no-secrets rule.
 */

import type { Construct } from "constructs";
import { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";

const VAULT_ID = "v64ocnykdqju4ui6j6pua56xw4";

/**
 * Build a 1Password item path for use in OnePasswordItem spec.
 * @param itemId The 1Password item ID within the homelab vault
 * @returns Full item path in format `vaults/{vaultId}/items/{itemId}`
 */
export function vaultItemPath(itemId: string): string {
  return `vaults/${VAULT_ID}/items/${itemId}`;
}

export type OnePasswordSecretOptions = {
  name?: string;
  namespace?: string;
  annotations?: Record<string, string>;
  labels?: Record<string, string>;
  type?: string;
};

/**
 * Sync a homelab-vault item into the cluster as a Secret, through the
 * 1Password operator.
 *
 * The Secret lands in the scope's namespace under the name cdk8s derives from
 * `id` unless `options` says otherwise. Callers pass the item ID or title,
 * never a vault path: this file is the one place a vault path is spelled out.
 * @param scope The chart or construct that owns the item
 * @param id The construct ID, which also seeds the generated Secret name
 * @param itemId The 1Password item ID or title within the homelab vault
 * @param options Optional metadata overrides (`name`, `namespace`, `annotations`,
 *   `labels`) and Kubernetes Secret `type` (e.g. `kubernetes.io/dockerconfigjson`)
 */
export function onePasswordSecret(
  scope: Construct,
  id: string,
  itemId: string,
  options?: OnePasswordSecretOptions,
): OnePasswordItem {
  const metadata = {
    ...(options?.name === undefined ? {} : { name: options.name }),
    ...(options?.namespace === undefined
      ? {}
      : { namespace: options.namespace }),
    ...(options?.annotations === undefined
      ? {}
      : { annotations: options.annotations }),
    ...(options?.labels === undefined ? {} : { labels: options.labels }),
  };
  const hasMetadata = Object.keys(metadata).length > 0;
  return new OnePasswordItem(scope, id, {
    spec: { itemPath: vaultItemPath(itemId) },
    ...(hasMetadata ? { metadata } : {}),
    ...(options?.type === undefined ? {} : { type: options.type }),
  });
}
