import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeReportRepositoryContract } from "#test/report-repository.contract.ts";
import { MemoryReportRepository } from "#test-fixtures/reports-memory";

describeReportRepositoryContract(
  "memory",
  memoryStoreHarness(() => new MemoryReportRepository()),
);
