import type { PlatformDefinitions } from "homelab/src/platform-model.ts";
import type { KubernetesSide } from "./kubernetes-side.ts";

export function mismatchedCredentialReaders(
  definitions: PlatformDefinitions,
  items: KubernetesSide["onePasswordItems"],
): string[] {
  return definitions.scopedCredentials
    .filter((credential) => {
      if (credential.consumer === "external") return false;
      const readers = items.filter(
        (item) => item.item === credential.itemTitle,
      );
      const billingExport = definitions.model.googleBillingExport;
      if (billingExport?.reader.itemTitle === credential.itemTitle) {
        if (billingExport.connection === null) return readers.length > 0;
        return (
          readers.length !== 1 ||
          readers[0]?.namespace !== billingExport.reader.namespace
        );
      }
      return !readers.some(
        (item) =>
          credential.namespace === undefined ||
          credential.namespace === item.namespace,
      );
    })
    .map((credential) => credential.itemTitle);
}
