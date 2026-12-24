/** Reviewed files that may name a provider endpoint directly. */
export const REVIEWED_PROVIDER_ENDPOINT_PATHS = new Set([
  // The billed-cost reconciliation reads the OpenAI Costs/Usage and Anthropic
  // Cost/Usage Report admin APIs as the payment authority; this is not an
  // inference path.
  "packages/temporal/src/shared/llm-billing/openai.ts",
  "packages/temporal/src/shared/llm-billing/anthropic.ts",
  // Hermes is a third-party program that only takes its endpoints from its own
  // .env file. This script points those endpoints at llm-gateway.
  "packages/dotfiles/run_after_hermes-gateway-routing.sh.tmpl",
  // `with-anthropic` runs third-party tools that take their endpoint from this
  // variable. The file points it at llm-gateway's Anthropic route.
  "packages/dotfiles/private_dot_config/private_fish/anthropic.env.example",
]);
