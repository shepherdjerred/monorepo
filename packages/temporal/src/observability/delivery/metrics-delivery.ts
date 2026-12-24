import { Gauge } from "prom-client";
import { register } from "#observability/metrics.ts";

/**
 * Obsolete objects a worker Application still holds after its last Delivery
 * sync. `retained-host` should fall to the hosts retired since; `other` needs
 * a reviewed prune, because no worker sync deletes it.
 */
export const deliveryPrunePendingObjects = new Gauge({
  name: "delivery_worker_prune_pending_objects",
  help: "Obsolete objects left prune-pending by the last Delivery sync of a worker Application, by whether they belong to a retained host",
  labelNames: ["application", "owner"] as const,
  registers: [register],
});
