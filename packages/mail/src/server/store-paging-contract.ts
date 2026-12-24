import { describe, expect, test } from "vitest";
import {
  buildSampleEnqueueInput,
  type HarnessCreator,
} from "./store-contract.ts";

/** Messages that share a timestamp page by descending id, each exactly once. */
async function testListPaging(createHarness: HarnessCreator): Promise<void> {
  const harness = await createHarness();
  const store = await harness.factory.open();
  try {
    const ids: string[] = [];
    for (let index = 0; index < 7; index++) {
      const { message } = await store.enqueueMessage(
        buildSampleEnqueueInput({ subject: `Message ${String(index)}` }),
      );
      ids.push(message.id);
    }

    const paged: string[] = [];
    for (const offset of [0, 3, 6]) {
      const page = await store.listMessages({ limit: 3, offset });
      expect(page.total).toBe(7);
      paged.push(...page.items.map((item) => item.id));
    }
    // All seven share a timestamp, so `id DESC` alone decides their order.
    expect(paged).toEqual(ids.toSorted().toReversed());

    expect(await store.listMessages({ limit: 3, offset: 9 })).toEqual({
      items: [],
      total: 7,
    });
  } finally {
    await store.close();
    await harness.cleanup();
  }
}

export function registerMailPagingContractSuite(
  label: string,
  createHarness: HarnessCreator,
): void {
  describe(`MailRepository paging contract (${label})`, () => {
    test("pages through messages that share a timestamp in id order without a skip or a repeat", async () => {
      await testListPaging(createHarness);
    });
  });
}
