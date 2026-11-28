// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLoad } from "@shepherdjerred/streambot/web/client/use-load.ts";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { click, mount, perform, stubFetch } from "./harness.ts";

const schema = z.object({ value: z.string() });

function Section(props: { url: string | null }) {
  const load = useLoad(props.url, schema);
  return (
    <div>
      <span>
        {load.state.status === "done"
          ? load.state.data.value
          : load.state.status}
      </span>
      <button onClick={load.retry}>Retry</button>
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
  await vi.waitFor(() =>
    expect(view.container.textContent).toContain("failed"),
  );
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await perform(() => calls[1]?.answer(200, { value: "ready" }));
  await vi.waitFor(() => expect(view.container.textContent).toContain("ready"));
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
