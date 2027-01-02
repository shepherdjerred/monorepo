import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeOpsRepositoryContract } from "#test/ops-repository.contract.ts";
import { InMemoryOpsRepository } from "#test-fixtures/ops-memory";

describeOpsRepositoryContract(
  "memory",
  memoryStoreHarness(() => new InMemoryOpsRepository()),
);
