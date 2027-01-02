import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import {
  ANALYTICS_CONTRACT_START,
  describeAnalyticsRepositoryContract,
} from "#test/analytics-repository.contract.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";

describeAnalyticsRepositoryContract(
  "memory",
  memoryStoreHarness(() => createInMemoryAnalyticsRepository(), {
    start: ANALYTICS_CONTRACT_START,
  }),
);
