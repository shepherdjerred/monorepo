import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeErrorsRepositoryContract } from "#test/errors-repository.contract.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";

describeErrorsRepositoryContract(
  "memory",
  memoryStoreHarness((clock) =>
    createInMemoryErrorsRepository({ now: () => clock.now() }),
  ),
);
