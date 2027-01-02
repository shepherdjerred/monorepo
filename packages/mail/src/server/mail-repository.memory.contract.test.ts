import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeMailRepositoryContract } from "#test/mail-repository.contract.ts";
import { MailStore } from "./store.ts";

describeMailRepositoryContract(
  "memory",
  memoryStoreHarness((clock) =>
    MailStore.open(":memory:", { nowIso: clock.iso() }),
  ),
);
