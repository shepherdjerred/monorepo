import { expect, test } from "vitest";
import { readEveryPage } from "#src/lib/query/read-every-page.ts";

test("follows the cursor to the last page, in order", async () => {
  const asked: (number | undefined)[] = [];
  const items = await readEveryPage((cursor: number | undefined) => {
    asked.push(cursor);
    const from = cursor ?? 0;
    return Promise.resolve({
      items: [from, from + 1],
      nextCursor: from < 4 ? from + 2 : null,
    });
  });
  expect(items).toEqual([0, 1, 2, 3, 4, 5]);
  expect(asked).toEqual([undefined, 2, 4]);
});
