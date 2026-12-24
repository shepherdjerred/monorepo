import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLoad } from "@shepherdjerred/streambot/web/client/use-load.ts";
import { ItemSection } from "@shepherdjerred/streambot/web/client/media/item-section.tsx";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { MemoryRouter } from "react-router";
import { InRoom, roomWith } from "./fixtures.tsx";
import { click, mount, perform, stubFetch } from "./harness.ts";

const schema = z.object({ value: z.string() });

function Section(props: { url: string | null }) {
  const load = useLoad(props.url, schema);
  return (
    <div>
      <span>
        {load.state.status === "done" || load.state.status === "degraded"
          ? load.state.data.value
          : load.state.status}
      </span>
      <span data-status>{load.state.status}</span>
      <button type="button" onClick={load.retry}>
        Retry
      </button>
      <MemoryRouter>
        <InRoom room={roomWith([])}>
          <ItemSection
            title="Items"
            load={load.state}
            items={(data) => [
              {
                key: data.value,
                kind: "video",
                title: data.value,
                actions: [],
                selection: null,
              },
            ]}
            empty="No items"
            onRetry={load.retry}
          />
        </InRoom>
      </MemoryRouter>
    </div>
  );
}

afterEach(() => vi.unstubAllGlobals());

test("loads, exposes errors, and retries the request", async () => {
  const calls = stubFetch();
  const client = new QueryClient();
  const view = await mount(
    <QueryClientProvider client={client}>
      <Section url="/data" />
    </QueryClientProvider>,
  );
  expect(view.container.textContent).toContain("loading");
  await perform(() =>
    calls[0]?.answer(500, { code: "unavailable", message: "Unavailable" }),
  );
  await vi.waitFor(() => expect(view.container.textContent).toContain("error"));
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await perform(() => calls[1]?.answer(200, { value: "ready" }));
  await vi.waitFor(() => expect(view.container.textContent).toContain("ready"));
  await view.unmount();
  client.clear();
});

test.each([
  [401, "unauthorized"],
  [403, "forbidden"],
  [404, "playlist_missing"],
])("a %i %s refresh does not expose cached data", async (status, code) => {
  const calls = stubFetch();
  const client = new QueryClient();
  const view = await mount(
    <QueryClientProvider client={client}>
      <Section url="/private" />
    </QueryClientProvider>,
  );
  await perform(() => calls[0]?.answer(200, { value: "secret" }));
  await vi.waitFor(() =>
    expect(view.container.textContent).toContain("secret"),
  );
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await perform(() =>
    calls[1]?.answer(status, { code, message: "Unavailable" }),
  );
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-status]")?.textContent).toBe(
      "error",
    ),
  );
  expect(view.container.textContent).not.toContain("secret");
  expect(view.container.querySelector(".status-error")).not.toBeNull();
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  await perform(() =>
    calls[2]?.answer(500, { code: "unavailable", message: "Unavailable" }),
  );
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(view.container.querySelector("[data-status]")?.textContent).toBe(
    "error",
  );
  expect(view.container.textContent).not.toContain("secret");
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(4));
  await perform(() => calls[3]?.answer(200, { value: "restored" }));
  await vi.waitFor(() =>
    expect(view.container.textContent).toContain("restored"),
  );
  await view.unmount();
  client.clear();
});

test("a transient refresh failure keeps data as degraded", async () => {
  const calls = stubFetch();
  const client = new QueryClient();
  const view = await mount(
    <QueryClientProvider client={client}>
      <Section url="/data" />
    </QueryClientProvider>,
  );
  await perform(() => calls[0]?.answer(200, { value: "ready" }));
  await vi.waitFor(() => expect(view.container.textContent).toContain("ready"));
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(view.container.textContent).toContain("ready");
  await perform(() =>
    calls[1]?.answer(500, { code: "unavailable", message: "Unavailable" }),
  );
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-status]")?.textContent).toBe(
      "degraded",
    ),
  );
  expect(view.container.textContent).toContain("ready");
  expect(view.container.querySelector("[data-row]")?.textContent).toContain(
    "ready",
  );
  expect(view.container.querySelector(".status-error")).not.toBeNull();
  await view.unmount();
  client.clear();
});

test("cancels an obsolete request and does not fetch a disabled URL", async () => {
  const calls = stubFetch();
  const client = new QueryClient();
  const node = (url: string | null) => (
    <QueryClientProvider client={client}>
      <Section url={url} />
    </QueryClientProvider>
  );
  const view = await mount(node("/first"));
  await view.rerender(node("/second"));
  expect(calls[0]?.init?.signal?.aborted).toBe(true);
  await view.rerender(node(null));
  expect(calls[1]?.init?.signal?.aborted).toBe(true);
  expect(calls).toHaveLength(2);
  await view.unmount();
  client.clear();
});
