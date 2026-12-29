import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { InRouter } from "#client/in-router.test-support.tsx";
import { createSearchDebounce, SearchField } from "./search-field.tsx";

describe("SearchField", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("renders an accessible search input bound to the current query", () => {
    const html = renderToStaticMarkup(
      <InRouter address="/library?q=dune">
        <SearchField
          label="Search the library by title"
          placeholder="Search the library"
          query="dune"
          limit={200}
          onChange={vi.fn()}
        />
      </InRouter>,
    );
    expect(html).toContain('type="search"');
    expect(html).toContain('value="dune"');
    expect(html).toContain('maxLength="200"');
    expect(html).toContain('enterKeyHint="search"');
    expect(html).toContain("Search the library by title");
  });

  test("debounces non-empty typing by 250ms and coalesces rapid keystrokes", () => {
    const flushed: string[] = [];
    const controller = createSearchDebounce({
      debounceMs: () => 250,
      onFlush: (value) => {
        flushed.push(value);
      },
      readAddress: () => "/library",
    });

    controller.onChange("d", false);
    vi.advanceTimersByTime(100);
    controller.onChange("du", false);
    vi.advanceTimersByTime(100);
    controller.onChange("  dune  ", false);
    vi.advanceTimersByTime(249);
    expect(flushed).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(flushed).toEqual(["dune"]);
  });

  test("flushes immediately when cleared to empty string", () => {
    const flushed: string[] = [];
    const controller = createSearchDebounce({
      debounceMs: () => 250,
      onFlush: (value) => {
        flushed.push(value);
      },
      readAddress: () => "/library?q=dune",
    });

    controller.onChange("dune part", false);
    vi.advanceTimersByTime(50);
    controller.onChange("", false);
    expect(flushed).toEqual([""]);

    vi.advanceTimersByTime(500);
    expect(flushed).toEqual([""]);
  });

  test("suppresses IME composition until compositionEnd", () => {
    const flushed: string[] = [];
    const controller = createSearchDebounce({
      debounceMs: () => 250,
      onFlush: (value) => {
        flushed.push(value);
      },
      readAddress: () => "/library",
    });

    controller.onChange("du", false);
    vi.advanceTimersByTime(100);
    controller.onCompositionStart();
    controller.onChange("duね", true);
    vi.advanceTimersByTime(500);
    expect(flushed).toEqual([]);

    controller.onCompositionEnd("duね");
    vi.advanceTimersByTime(249);
    expect(flushed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(flushed).toEqual(["duね"]);
  });

  test("flushes immediately on Enter outside IME composition and respects cancel / navigation", () => {
    const flushed: string[] = [];
    let address = "/library";
    const controller = createSearchDebounce({
      debounceMs: () => 250,
      onFlush: (value) => {
        flushed.push(value);
      },
      readAddress: () => address,
    });

    controller.onChange("alien", false);
    controller.onEnter("alien", false);
    expect(flushed).toEqual(["alien"]);
    vi.advanceTimersByTime(300);
    expect(flushed).toEqual(["alien"]);

    // Navigation during debounce drops the stale pending update.
    controller.onChange("stale", false);
    address = "/history";
    vi.advanceTimersByTime(300);
    expect(flushed).toEqual(["alien"]);

    // Cancel (unmount) drops pending timers.
    controller.onChange("unmounted", false);
    controller.cancel();
    vi.advanceTimersByTime(300);
    expect(flushed).toEqual(["alien"]);
  });
});
