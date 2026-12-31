import { describe } from "vitest";
import type { FacetStore } from "../../v1/types.ts";
import { describeCrudContract } from "./crud-contract.ts";
import { describeSyncContract } from "./sync-contract.ts";
import { describeTaskMoveAndRecurrenceContract } from "./task-move-recurrence-contract.ts";

export function describeFacetStoreContract(
  name: string,
  createStore: () => Promise<FacetStore> | FacetStore,
): void {
  describe(`FacetStore contract: ${name}`, () => {
    describeSyncContract(createStore);
    describeCrudContract(createStore);
    describeTaskMoveAndRecurrenceContract(createStore);
  });
}
