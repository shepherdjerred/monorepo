import { OTLP_GATEWAY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";

// The alloy-gateway Deployment is the single OTLP entry point for every
// in-cluster trace producer: it forwards all spans to Tempo and is the future
// fan-out for additional consumers. Producers must not point at Tempo
// directly, or they bypass that fan-out.
export const OTLP_GATEWAY_BASE_URL = OTLP_GATEWAY_ENDPOINT.url;
