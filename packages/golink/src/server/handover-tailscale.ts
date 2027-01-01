import { createLogger } from "@shepherdjerred/otel-ts/logger";
import {
  reconcileTailscaleHostnameHandover,
  resolveInClusterCoordinates,
  TailscaleHandoverBootstrapSchema,
} from "#infrastructure/tailscale-handover.ts";

const config = TailscaleHandoverBootstrapSchema.parse(Bun.env);
const cluster = await resolveInClusterCoordinates();
const result = await reconcileTailscaleHostnameHandover({
  config,
  ...cluster,
});

const logger = createLogger({
  service: "golink",
  module: "handover-tailscale",
});
logger.info("golink_tailscale_handover_completed", result);
