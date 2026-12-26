import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";

export const illegalMemoryStoreImport = typeof createInMemoryErrorsRepository;
