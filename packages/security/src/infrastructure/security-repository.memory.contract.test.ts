import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { createInMemorySecurityRepository } from "#infrastructure/in-memory-repository.ts";
import { describeSecurityRepositoryContract } from "#test/security-repository.contract.ts";

describeSecurityRepositoryContract(
  "memory",
  memoryStoreHarness(() => createInMemorySecurityRepository()),
);
