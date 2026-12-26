import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";

export const illegalMemoryStoreImport =
  typeof createInMemoryAnalyticsRepository;
