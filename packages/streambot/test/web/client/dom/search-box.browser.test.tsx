import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useNavigate, MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SearchBox } from "@shepherdjerred/streambot/web/client/search/search-box.tsx";
import { InRoom, roomWith } from "./fixtures.tsx";
import { button, click, mount, perform, stubFetch } from "./harness.ts";
import type { Mounted } from "./harness.ts";

let view: Mounted;

function Links() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => void navigate("/?q=beta")}>
        Beta
      </button>
      <button type="button" onClick={() => void navigate("/library")}>
        Library
      </button>
      <button type="button" onClick={() => void navigate(-1)}>
        Back
      </button>
    </>
  );
}

function field(): HTMLInputElement {
  const found = view.container.querySelector("input");
  if (!(found instanceof HTMLInputElement)) throw new TypeError("No input");
  return found;
}

async function type(text: string) {
  const input = field();
  await perform(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  stubFetch();
  view = await mount(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/?q=alpha"]}>
        <InRoom room={roomWith([])}>
          <SearchBox />
          <Links />
        </InRoom>
      </MemoryRouter>
    </QueryClientProvider>,
  );
});

afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

test("the input follows the address, through typing, links and Back", async () => {
  expect(field().value).toBe("alpha");
  await type("alpha draft");
  expect(field().value).toBe("alpha draft");
  await click(button(view.container, "Beta"));
  expect(field().value).toBe("beta");
  // Typing searches as it goes, so the draft is the entry Back returns to.
  await click(button(view.container, "Back"));
  expect(field().value).toBe("alpha draft");
  await click(button(view.container, "Library"));
  expect(field().value).toBe("");
});

test("a submitted search is replaced by the earlier one on Back", async () => {
  await click(button(view.container, "Library"));
  await type("gamma");
  await perform(() => {
    view.container.querySelector("form")?.requestSubmit();
  });
  expect(field().value).toBe("gamma");
  await click(button(view.container, "Back"));
  expect(field().value).toBe("");
});
