import { useEffect, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page as screen, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { usePinnedScroll } from "./use-pinned-scroll.ts";

const SCREEN = window.innerHeight;

/** A page as tall as its content says, following that content. */
function Page(props: { readonly content: { readonly height: number } }) {
  const { pinned, scrollToBottom } = usePinnedScroll(props.content);
  return (
    <div style={{ height: props.content.height }}>
      <p>{pinned ? "at the bottom" : "scrolled away"}</p>
      <button
        type="button"
        style={{ position: "fixed", bottom: 0 }}
        onClick={scrollToBottom}
      >
        Jump
      </button>
    </div>
  );
}

/** Grows by a line on every wheel event, as an answer does meanwhile. */
function Writing() {
  const [content, setContent] = useState({ height: SCREEN * 3 });
  return (
    <div
      data-testid="writing"
      onWheel={() => {
        setContent((current) => ({ height: current.height + 24 }));
      }}
    >
      <Page content={content} />
    </div>
  );
}

const bottom = () => document.documentElement.scrollHeight - window.innerHeight;

afterEach(async () => {
  await cleanup();
  window.scrollTo(0, 0);
});

describe("usePinnedScroll", () => {
  test("follows content that grows while the reader is at the bottom", async () => {
    const page = await render(<Page content={{ height: SCREEN / 2 }} />);
    await page.rerender(<Page content={{ height: SCREEN * 3 }} />);
    await vi.waitFor(() => {
      expect(window.scrollY).toBeCloseTo(bottom(), 0);
    });
    await page.rerender(<Page content={{ height: SCREEN * 4 }} />);
    await vi.waitFor(() => {
      expect(window.scrollY).toBeCloseTo(bottom(), 0);
    });
    await expect.element(page.getByText("at the bottom")).toBeInTheDocument();
  });

  test("keeps following when the content gets shorter first", async () => {
    const page = await render(<Page content={{ height: SCREEN * 3 }} />);
    window.scrollTo(0, bottom());
    await expect.element(page.getByText("at the bottom")).toBeInTheDocument();
    await page.rerender(<Page content={{ height: SCREEN * 2 }} />);
    await page.rerender(<Page content={{ height: SCREEN * 4 }} />);
    await vi.waitFor(() => {
      expect(window.scrollY).toBeCloseTo(bottom(), 0);
    });
  });

  test("leaves a reader who scrolled up where they are", async () => {
    const page = await render(<Page content={{ height: SCREEN * 3 }} />);
    window.scrollTo(0, 200);
    await expect.element(page.getByText("scrolled away")).toBeInTheDocument();
    await page.rerender(<Page content={{ height: SCREEN * 4 }} />);
    await expect.element(page.getByText("scrolled away")).toBeInTheDocument();
    expect(window.scrollY).toBe(200);
  });

  test("does not move the page when only the reader's place changes", async () => {
    const content = { height: SCREEN * 3 };
    const page = await render(<Page content={content} />);
    window.scrollTo(0, 200);
    await expect.element(page.getByText("scrolled away")).toBeInTheDocument();
    const near = bottom() - 60;
    window.scrollTo(0, near);
    await expect.element(page.getByText("at the bottom")).toBeInTheDocument();
    await page.rerender(<Page content={content} />);
    expect(window.scrollY).toBeCloseTo(near, 0);
  });

  test("lets small scrolls up get away while the content grows", async () => {
    await render(<Writing />);
    window.scrollTo(0, bottom());
    await expect.element(screen.getByText("at the bottom")).toBeInTheDocument();
    for (let notch = 0; notch < 12; notch += 1) {
      await userEvent.wheel(screen.getByTestId("writing"), {
        delta: { y: -25 },
      });
    }
    await expect.element(screen.getByText("scrolled away")).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(bottom() - window.scrollY).toBeGreaterThan(250);
    });
  });
});

/** Arrives from a timer, as streamed text does, with nothing to flush it. */
function Arriving() {
  const [content, setContent] = useState({ height: SCREEN * 2 });
  useEffect(() => {
    const timer = setInterval(() => {
      setContent((current) => ({ height: current.height + 400 }));
    }, 60);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return <Page content={content} />;
}

test("follows a large piece of text that arrives at once", async () => {
  await render(<Arriving />);
  window.scrollTo(0, bottom());
  await vi.waitFor(() => {
    expect(document.documentElement.scrollHeight).toBeGreaterThan(
      SCREEN * 2 + 3000,
    );
  });
  expect(bottom() - window.scrollY).toBeLessThan(500);
});

test("keeps up with text that arrives while jumping to the latest", async () => {
  await render(<Arriving />);
  window.scrollTo(0, 0);
  await expect.element(screen.getByText("scrolled away")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Jump" }));
  const asked = document.documentElement.scrollHeight;
  await vi.waitFor(() => {
    expect(document.documentElement.scrollHeight).toBeGreaterThan(asked + 2000);
  });
  expect(bottom() - window.scrollY).toBeLessThan(500);
});
