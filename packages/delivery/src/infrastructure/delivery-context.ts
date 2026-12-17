import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type { DeliveryPolicy } from "./config.ts";
import type { Database } from "./database.ts";
import type { ForumPolicyReader } from "./forum/policy-reader.ts";

/**
 * The state every Delivery operation reads. `Delivery` in delivery.ts is its
 * only implementation. This module must stay a leaf: it imports no operation
 * module, so operations can type `this` without importing the assembled class.
 */
export type DeliveryContext = {
  readonly database: Database;
  readonly repositoryId: number;
  readonly catalog: ServiceIndex;
  readonly forumPolicyReader: ForumPolicyReader;
  readonly policy: DeliveryPolicy;
};
