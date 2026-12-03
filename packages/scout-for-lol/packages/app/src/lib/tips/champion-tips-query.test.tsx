import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TIPS_CONTENT_ROOT } from "@scout-for-lol/data/tips/output/client.ts";
import { diskTipsFetcher } from "@scout-for-lol/data/tips/output/disk-fetcher.fixture.ts";
import {
  championTipsQuery,
  useChampionTips,
} from "#src/lib/tips/champion-tips-query.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The site origin, served from the committed files, plus what to override. */
function stubOrigin(
  override?: (
    url: string,
  ) => Response | Promise<Response | undefined> | undefined,
): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    urls.push(input);
    return (
      (await override?.(input)) ??
      (await diskTipsFetcher(input, { signal: null }))
    );
  });
  return urls;
}

/**
 * `retryOnMount: false` keeps a failed read as the page would see it right
 * after the failure: a server render would otherwise start it over.
 */
function client(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retryOnMount: false } },
  });
}

/** Read a champion's tips once, with no retries and a cache of its own. */
async function readTips(queryClient: QueryClient, key: string) {
  return await queryClient.query({
    ...championTipsQuery(key, { cache: new Map() }),
    retry: false,
  });
}

describe("championTipsQuery", () => {
  test("reads the champion's file from the site origin", async () => {
    const urls = stubOrigin();
    const file = await readTips(client(), "Ahri");
    expect(file?.champion).toBe("Ahri");
    expect(urls).toEqual([`${TIPS_CONTENT_ROOT}/champions/Ahri.json`]);
  });

  test("a champion with no file is null, not an error", async () => {
    stubOrigin();
    expect(await readTips(client(), "Elise")).toBeNull();
  });
});

function Probe(props: { keys: readonly string[] }) {
  const tips = useChampionTips(props.keys);
  return (
    <p>
      {tips.pending ? "pending" : "ready"}:
      {tips.files.map((file) => file?.champion ?? "none").join(",")}
    </p>
  );
}

function render(queryClient: QueryClient, keys: readonly string[]): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Probe keys={keys} />
    </QueryClientProvider>,
  );
}

describe("useChampionTips", () => {
  test("is pending until the files are read, then answers in key order", async () => {
    stubOrigin();
    const queryClient = client();
    expect(render(queryClient, ["Ahri", "Elise"])).toContain("pending");
    await Promise.all([
      readTips(queryClient, "Ahri"),
      readTips(queryClient, "Elise"),
    ]);
    expect(render(queryClient, ["Ahri", "Elise"])).toContain("ready:Ahri,none");
  });

  test("a failed download leaves the page without that champion's tips", async () => {
    stubOrigin(() => new Response("down", { status: 503 }));
    const queryClient = client();
    await expect(readTips(queryClient, "Ahri")).rejects.toThrow(
      "failed to load",
    );
    expect(render(queryClient, ["Ahri"])).toContain("ready:none");
  });

  test("a file that breaks its schema is a broken contract and throws", async () => {
    stubOrigin((url) =>
      url.endsWith("/Zed.json")
        ? Response.json({ schemaVersion: 1 })
        : undefined,
    );
    const queryClient = client();
    await expect(readTips(queryClient, "Zed")).rejects.toThrow();
    expect(() => render(queryClient, ["Zed"])).toThrow();
  });

  test("a file for the wrong champion throws, not a missing file", async () => {
    stubOrigin(async (url) =>
      url.endsWith("/Zed.json")
        ? await diskTipsFetcher(`${TIPS_CONTENT_ROOT}/champions/Ahri.json`, {
            signal: null,
          })
        : undefined,
    );
    const queryClient = client();
    await expect(readTips(queryClient, "Zed")).rejects.toThrow(
      "holds tips for Ahri, expected Zed",
    );
    expect(() => render(queryClient, ["Zed"])).toThrow(
      "holds tips for Ahri, expected Zed",
    );
  });
});
