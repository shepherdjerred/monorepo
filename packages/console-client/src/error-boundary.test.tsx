import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ConsoleErrorBoundary,
  ConsoleErrorFallback,
  formatConsoleError,
} from "./error-boundary.tsx";

describe("formatConsoleError", () => {
  it("extracts Error messages and trimmed strings", () => {
    expect(formatConsoleError(new Error("  database unreachable  "))).toBe(
      "database unreachable",
    );
    expect(formatConsoleError("  network reset  ")).toBe("network reset");
  });

  it("falls back to a clear default for empty or non-Error values", () => {
    expect(formatConsoleError(new Error("   "))).toBe(
      "An unexpected error occurred.",
    );
    expect(formatConsoleError("")).toBe("An unexpected error occurred.");
    expect(formatConsoleError(null)).toBe("An unexpected error occurred.");
    expect(formatConsoleError({ code: 500 })).toBe(
      "An unexpected error occurred.",
    );
  });
});

describe("ConsoleErrorFallback", () => {
  it("renders an accessible alert banner with error message, Try again, and Reload page", () => {
    const html = renderToStaticMarkup(
      <ConsoleErrorFallback
        error={new Error("Failed to load deployments")}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('data-console-error-boundary=""');
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-sev="error"');
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Failed to load deployments");
    expect(html).toContain("Try again");
    expect(html).toContain("Reload page");
  });

  it("omits Try again when onReset is not provided and supports a custom title", () => {
    const html = renderToStaticMarkup(
      <ConsoleErrorFallback
        error="Session expired"
        title="Console unavailable"
      />,
    );
    expect(html).toContain("Console unavailable");
    expect(html).toContain("Session expired");
    expect(html).not.toContain("Try again");
    expect(html).toContain("Reload page");
  });
});

describe("ConsoleErrorBoundary", () => {
  it("renders children when healthy", () => {
    const html = renderToStaticMarkup(
      <ConsoleErrorBoundary>
        <p>Console healthy</p>
      </ConsoleErrorBoundary>,
    );
    expect(html).toBe("<p>Console healthy</p>");
  });

  it("derives error state, invokes onError, and resets cleanly", () => {
    const thrown = new Error("Widget render failed");
    const onError = vi.fn();
    const onReset = vi.fn();
    const boundary = new ConsoleErrorBoundary({
      children: <p>OK</p>,
      onError,
      onReset,
    });

    const nextState = ConsoleErrorBoundary.getDerivedStateFromError(thrown);
    expect(nextState).toEqual({ hasError: true, error: thrown });

    boundary.state = nextState;
    boundary.componentDidCatch(thrown, { componentStack: "\n  at Broken" });
    expect(onError).toHaveBeenCalledWith(thrown, {
      componentStack: "\n  at Broken",
    });

    const fallbackHtml = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain("Widget render failed");
    expect(fallbackHtml).toContain("Try again");
    expect(fallbackHtml).toContain("Reload page");

    const setState = vi.fn();
    boundary.setState = setState;
    boundary.reset();
    expect(onReset).toHaveBeenCalledOnce();
    expect(setState).toHaveBeenCalledWith({
      hasError: false,
      error: undefined,
    });
  });

  it("resets error state when resetKeys change", () => {
    const boundary = new ConsoleErrorBoundary({
      children: <p>OK</p>,
      resetKeys: ["route-b"],
    });
    boundary.state = { hasError: true, error: new Error("boom") };
    const setState = vi.fn();
    boundary.setState = setState;

    boundary.componentDidUpdate({
      children: <p>OK</p>,
      resetKeys: ["route-b"],
    });
    expect(setState).not.toHaveBeenCalled();

    boundary.componentDidUpdate({
      children: <p>OK</p>,
      resetKeys: ["route-a"],
    });
    expect(setState).toHaveBeenCalledWith({
      hasError: false,
      error: undefined,
    });
  });
});
