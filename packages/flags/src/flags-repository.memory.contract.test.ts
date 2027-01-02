import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeFlagsRepositoryContract } from "#test/flags-repository.contract.ts";
import { asyncFlagsRepository } from "./repository.ts";
import { FlagStore } from "./store.ts";

describeFlagsRepositoryContract(
  "memory",
  memoryStoreHarness((clock) =>
    asyncFlagsRepository(
      FlagStore.open(":memory:", { now: () => clock.now() }),
    ),
  ),
);
