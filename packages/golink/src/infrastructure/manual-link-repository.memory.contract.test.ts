import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeManualLinkRepositoryContract } from "#test/manual-link-repository.contract.ts";
import { createInMemoryManualLinkRepository } from "#infrastructure/db.ts";

describeManualLinkRepositoryContract(
  "memory",
  memoryStoreHarness(() => createInMemoryManualLinkRepository()),
);
