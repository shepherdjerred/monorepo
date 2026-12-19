import type { Chart } from "cdk8s";
import { ConfigMap } from "cdk8s-plus-31";

/**
 * The public half of the `llm-gateway` CONNECT proxy's interception CA, for
 * in-cluster clients that route subscription traffic through `llm-proxy`.
 *
 * 1Password item `llm-gateway` holds this certificate beside its private key
 * and the admin token, and the operator syncs an item whole: mounting it in a
 * client namespace would copy the signing key there. So the certificate, which
 * is public (the gateway serves it at `/ca.pem`), is pinned here instead. A CA
 * rotation replaces this file in the same change that rolls the gateway; see
 * the wiki how-to "Rotate provider credentials".
 */
export const LLM_GATEWAY_PUBLIC_CA_PEM = await Bun.file(
  new URL("public-ca.pem", import.meta.url),
).text();

const CERTIFICATE_PATTERN =
  /^-----BEGIN CERTIFICATE-----\n[\d+/=A-Za-z\n]+-----END CERTIFICATE-----\n$/u;
if (!CERTIFICATE_PATTERN.test(LLM_GATEWAY_PUBLIC_CA_PEM)) {
  throw new Error(
    "public-ca.pem must hold exactly one PEM certificate and nothing else",
  );
}

/** Key and file name of the certificate inside the client ConfigMap. */
export const LLM_GATEWAY_CA_FILE = "ca.pem";

/** Publish the public gateway CA into a client chart's namespace. */
export function createLlmGatewayCaConfigMap(chart: Chart): ConfigMap {
  return new ConfigMap(chart, "llm-gateway-public-ca", {
    metadata: { name: "llm-gateway-public-ca" },
    data: { [LLM_GATEWAY_CA_FILE]: LLM_GATEWAY_PUBLIC_CA_PEM },
  });
}
