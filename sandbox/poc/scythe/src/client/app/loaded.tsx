import {
  createContext,
  useContext,
  type ReactElement,
  type ReactNode,
} from "react";

export type LoadedErrorEntry = {
  readonly key: string;
  readonly error: unknown;
};

export type LoadedErrors = readonly [LoadedErrorEntry, ...LoadedErrorEntry[]];

export type LoadedMeta = {
  readonly errors: readonly LoadedErrorEntry[];
};

export type LoadedValue<T> =
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly data: T;
      readonly staleError?: unknown;
    }
  | { readonly status: "error"; readonly error: unknown };

export type LoadedDefaults = {
  readonly fallback: ReactNode;
  readonly renderError: (errors: LoadedErrors) => ReactNode;
};

const LoadedDefaultsContext = createContext<LoadedDefaults | null>(null);

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  return "Unknown error";
}

export const Loaded = {
  fromQuery<T>(query: {
    readonly data: T | undefined;
    readonly error: unknown;
    readonly isError: boolean;
  }): LoadedValue<T> {
    if (query.data !== undefined) {
      return query.isError
        ? { status: "ready", data: query.data, staleError: query.error }
        : { status: "ready", data: query.data };
    }
    if (query.isError) {
      return { status: "error", error: query.error };
    }
    return { status: "loading" };
  },

  getOrElse<T>(value: LoadedValue<T>, fallback: T): T {
    return value.status === "ready" ? value.data : fallback;
  },

  messageOf(error: unknown): string {
    return formatErrorMessage(error);
  },
};

export function LoadingBlockDefaults({
  fallback,
  renderError,
  children,
}: LoadedDefaults & { readonly children: ReactNode }): ReactElement {
  return (
    <LoadedDefaultsContext.Provider value={{ fallback, renderError }}>
      {children}
    </LoadedDefaultsContext.Provider>
  );
}

export function LoadingBlock<T>({
  value,
  fallback,
  renderError,
  children,
}: {
  readonly value: LoadedValue<T>;
  readonly fallback?: ReactNode;
  readonly renderError?: (errors: LoadedErrors) => ReactNode;
  readonly children: (data: T, meta: LoadedMeta) => ReactNode;
}): ReactElement {
  const defaults = useContext(LoadedDefaultsContext);

  if (value.status === "loading") {
    return <>{fallback ?? defaults?.fallback ?? <p>Loading...</p>}</>;
  }

  if (value.status === "error") {
    const errors: LoadedErrors = [{ key: "value", error: value.error }];
    if (renderError !== undefined) {
      return <>{renderError(errors)}</>;
    }
    if (defaults !== null) {
      return <>{defaults.renderError(errors)}</>;
    }
    return <div role="alert">{formatErrorMessage(value.error)}</div>;
  }

  const meta: LoadedMeta = {
    errors:
      value.staleError === undefined
        ? []
        : [{ key: "value", error: value.staleError }],
  };
  return <>{children(value.data, meta)}</>;
}
