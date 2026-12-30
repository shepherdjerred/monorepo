import { Component, type ErrorInfo, type ReactNode } from "react";
import { Banner } from "@shepherdjerred/console-ui/components/banner.tsx";
import { Button } from "@shepherdjerred/console-ui/components/button.tsx";
import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { reportCaughtConsoleError } from "./error-reporting.ts";

const FALLBACK_MESSAGE = "An unexpected error occurred.";

/** Extracts a non-empty human-readable message from an unknown thrown value. */
export function formatConsoleError(error: unknown): string {
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    if (trimmed.length > 0) return trimmed;
  }
  if (typeof error === "string") {
    const trimmed = error.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return FALLBACK_MESSAGE;
}

export type ConsoleErrorFallbackProps = {
  /** The thrown error or rejection reason. */
  readonly error: unknown;
  /** Short heading shown beside the error glyph. @default "Something went wrong" */
  readonly title?: string;
  /** Optional reset/retry handler; renders a primary "Try again" button when set. */
  readonly onReset?: () => void;
  /** Optional reload handler; defaults to `globalThis.location.reload()`. */
  readonly onReload?: () => void;
};

function reloadPage(): void {
  globalThis.location.reload();
}

/**
 * Accessible, design-system-consistent recovery UI for caught console errors.
 * Renders a `console-ui` error `Banner` with `role="alert"`, the formatted
 * error message, an optional "Try again" reset button, and a "Reload page" button.
 */
export function ConsoleErrorFallback({
  error,
  title = "Something went wrong",
  onReset,
  onReload = reloadPage,
}: ConsoleErrorFallbackProps): React.JSX.Element {
  return (
    <div data-console-error-boundary="">
      <Banner
        severity="error"
        label={title}
        role="alert"
        actions={
          <>
            {onReset === undefined ? null : (
              <Button type="button" variant="primary" onClick={onReset}>
                Try again
              </Button>
            )}
            <Button type="button" onClick={onReload}>
              Reload page
            </Button>
          </>
        }
      >
        {formatConsoleError(error)}
      </Banner>
    </div>
  );
}

export type ConsoleErrorBoundaryProps = {
  readonly children: ReactNode;
  /** Short heading shown in the fallback banner. @default "Something went wrong" */
  readonly title?: string;
  /**
   * Called when an error is caught. Defaults to `reportCaughtConsoleError` so
   * boundaries report to Bugsink/Sentry even when mounted without `onCaughtError`.
   */
  readonly onError?: (error: unknown, info: ErrorInfo) => void;
  /** Called before clearing error state when the operator clicks "Try again". */
  readonly onReset?: () => void;
  /** Override the "Reload page" handler (primarily for tests). */
  readonly onReload?: () => void;
  /** When any value in this list changes, an active error state resets automatically. */
  readonly resetKeys?: readonly unknown[];
  /** Custom fallback renderer; defaults to `ConsoleErrorFallback`. */
  readonly fallback?: (props: ConsoleErrorFallbackProps) => ReactNode;
};

type ConsoleErrorBoundaryState =
  | { readonly hasError: false; readonly error: undefined }
  | { readonly hasError: true; readonly error: unknown };

const INITIAL_STATE: ConsoleErrorBoundaryState = {
  hasError: false,
  error: undefined,
};

function keysChanged(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (previous === next) return false;
  if (previous === undefined || next === undefined) return true;
  if (previous.length !== next.length) return true;
  return previous.some((value, index) => !Object.is(value, next[index]));
}

/**
 * Shared React ErrorBoundary for operator consoles. Catches render errors so a
 * broken view renders a recovery banner instead of an unmounted white screen,
 * reports the error to the console browser error reporter, and supports reset
 * or full page reload.
 */
export class ConsoleErrorBoundary extends Component<
  ConsoleErrorBoundaryProps,
  ConsoleErrorBoundaryState
> {
  override state: ConsoleErrorBoundaryState = INITIAL_STATE;

  static getDerivedStateFromError(error: unknown): ConsoleErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (this.props.onError === undefined) {
      reportCaughtConsoleError(error);
    } else {
      this.props.onError(error, info);
    }
  }

  override componentDidUpdate(prevProps: ConsoleErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      keysChanged(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState(INITIAL_STATE);
    }
  }

  readonly reset = (): void => {
    this.props.onReset?.();
    this.setState(INITIAL_STATE);
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const fallbackProps: ConsoleErrorFallbackProps = {
      error: this.state.error,
      ...(this.props.title === undefined ? {} : { title: this.props.title }),
      onReset: this.reset,
      ...(this.props.onReload === undefined
        ? {}
        : { onReload: this.props.onReload }),
    };
    if (this.props.fallback !== undefined) {
      return this.props.fallback(fallbackProps);
    }
    return <ConsoleErrorFallback {...fallbackProps} />;
  }
}

/**
 * Standard TanStack Router `defaultErrorComponent` for operator consoles.
 * Keeps the outer console shell and navigation mounted while offering route
 * retry (`reset()` + `router.invalidate()`) and full page reload.
 */
export function ConsoleRouteError({
  error,
  reset,
}: ErrorComponentProps): React.JSX.Element {
  const router = useRouter();

  const handleReset = (): void => {
    reset();
    void router.invalidate();
  };

  return <ConsoleErrorFallback error={error} onReset={handleReset} />;
}
