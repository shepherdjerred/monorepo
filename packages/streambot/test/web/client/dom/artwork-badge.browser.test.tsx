import { afterEach, describe, expect, test } from "vitest";
import { Artwork } from "@shepherdjerred/streambot/web/client/media/artwork.tsx";
import "@shepherdjerred/streambot/web/client/styles/theme.css";
import "@shepherdjerred/streambot/web/client/styles/row.css";
import { mount, type Mounted } from "./harness.ts";

let view: Mounted;

afterEach(async () => {
  await view.unmount();
});

describe("AI cover badge", () => {
  test("an AI cover keeps its box and names the voice in a corner badge", async () => {
    view = await mount(
      <Artwork
        item={{
          kind: "history",
          artworkUrl: "/art.png",
          badge: { kind: "ai-cover", label: "Plankton" },
        }}
        shape="poster"
      />,
    );
    const frame = view.container.querySelector(".artwork-badged");
    expect(frame?.className).toContain("artwork-wide");
    expect(frame?.querySelector("img")?.className).toContain("artwork-fill");
    const badge = frame?.querySelector(".artwork-badge");
    expect(badge?.textContent).toBe("Plankton cover");
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
    expect(getComputedStyle(badge ?? document.body).position).toBe("absolute");
  });

  test("a thumbnail badge is the microphone alone, with the label as its tooltip", async () => {
    view = await mount(
      <Artwork
        item={{
          kind: "song",
          badge: { kind: "ai-cover", label: "Plankton" },
        }}
        shape="thumb"
      />,
    );
    const badge = view.container.querySelector(".artwork-badge");
    expect(badge?.getAttribute("title")).toBe("Plankton cover");
    expect(badge?.textContent).toBe("");
    expect(view.container.querySelector(".artwork-empty")).not.toBeNull();
  });
});
