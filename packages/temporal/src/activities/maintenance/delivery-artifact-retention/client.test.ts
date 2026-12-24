import { expect, test, vi } from "vitest";
import { s3Over } from "#activities/maintenance/seaweedfs-lifecycle/s3-over.ts";
import { retentionEvaluator, retentionStore } from "./client.ts";

const modified = "2026-01-01T00:00:00.000Z";
const FIELDS = {
  Key: "<Key>a</Key>",
  Size: "<Size>1</Size>",
  LastModified: `<LastModified>${modified}</LastModified>`,
  ETag: "<ETag>&quot;e&quot;</ETag>",
};

function listing(end: string, fields: Partial<typeof FIELDS> = FIELDS) {
  const { client, requests } = s3Over(() => ({
    status: 200,
    xml: `<ListBucketResult>${end}<Contents>${Object.values(fields).join("")}</Contents></ListBucketResult>`,
  }));
  return { store: retentionStore(client), requests };
}

test("reads complete pages and continues from the store's token", async () => {
  const page = listing(
    "<IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken>",
  );
  await expect(page.store.list("now")).resolves.toEqual({
    objects: [{ key: "a", size: 1, lastModified: modified, etag: '"e"' }],
    nextToken: "next",
  });
  expect(page.requests[0]).toMatchObject({
    path: "/delivery-artifacts/",
    query: expect.stringContaining("continuation-token=now"),
  });
});

test.each([
  "",
  "<IsTruncated>true</IsTruncated>",
  "<IsTruncated>false</IsTruncated><NextContinuationToken>more</NextContinuationToken>",
])("a listing that may be incomplete is refused: %s", async (end) => {
  await expect(listing(end).store.list(undefined)).rejects.toThrow(
    "does not say if it ends",
  );
});

test.each(["Key", "Size", "LastModified", "ETag"])(
  "an object without its %s is refused",
  async (field) => {
    await expect(
      listing("<IsTruncated>false</IsTruncated>", {
        ...FIELDS,
        [field]: "",
      }).store.list(undefined),
    ).rejects.toThrow("incompletely");
  },
);

const problem = (code: string) => `<Error><Code>${code}</Code></Error>`;

test("a delete is conditional on the listed ETag", async () => {
  const object = { key: "a", size: 1, lastModified: modified, etag: '"e"' };
  const answers = [
    { status: 204, xml: "" },
    { status: 412, xml: problem("PreconditionFailed") },
    { status: 403, xml: problem("AccessDenied") },
  ];
  const { client, requests } = s3Over(
    () => answers.shift() ?? { status: 500, xml: "" },
  );
  const store = retentionStore(client);
  await expect(store.delete(object)).resolves.toBe("deleted");
  await expect(store.delete(object)).resolves.toBe("changed");
  await expect(store.delete(object)).rejects.toThrow();
  expect(requests).toHaveLength(3);
  for (const request of requests)
    expect(request).toMatchObject({
      method: "DELETE",
      path: "/delivery-artifacts/a",
      headers: { "if-match": '"e"' },
    });
});

test("evaluates with the read token only, and refuses an answer it cannot parse", async () => {
  const env = {
    DELIVERY_API_URL: "http://delivery.test",
    DELIVERY_READ_TOKEN: "read",
    DELIVERY_EXECUTOR_TOKEN: "execute",
  };
  const transport = vi.fn<typeof fetch>();
  transport.mockResolvedValue(Response.json({ candidates: [] }));
  await expect(
    retentionEvaluator(
      env,
      transport,
    )({
      scope: "recheck",
      objects: [{ key: "a", size: 1, lastModified: modified }],
    }),
  ).rejects.toThrow();
  const [url, init] = transport.mock.calls[0] ?? [];
  expect(url).toBe("http://delivery.test/api/v1/artifacts/retention");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer read");
  expect(() =>
    retentionEvaluator({ ...env, DELIVERY_READ_TOKEN: "" }, transport),
  ).toThrow("DELIVERY_READ_TOKEN");
});
