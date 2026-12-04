import { expect, test } from "vitest";
import { PROD_NODE_INTERNAL_IP } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { PROD_NODE_INTERNAL_IP as SHARED_PROD_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";

// Temporal's post-quantum probe reads the node addresses from the dependency-free
// module, because nodes.ts imports cdk8s. Both must name the same node.
test("the shared node-address module agrees with the cdk8s node registry", () => {
  expect(SHARED_PROD_NODE_INTERNAL_IP).toBe(PROD_NODE_INTERNAL_IP);
});
