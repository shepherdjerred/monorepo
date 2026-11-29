import { Button, HeaderBar } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ReactNode } from "react";

export function PageRead<T>({
  state,
  title,
  loading,
  retry,
  recover,
  children,
}: {
  state: Loaded<T>;
  title: string;
  loading: string;
  retry: () => void;
  recover?: (error: unknown) => ReactNode;
  children: (data: T) => ReactNode;
}) {
  const documentTitle = title === "Errors" ? title : `${title} · Errors`;
  return (
    <LoadingBlock
      values={{ page: state }}
      fallback={
        <main>
          <title>{documentTitle}</title>
          <HeaderBar title={title} />
          <p className="er-state" role="status">
            {loading}
          </p>
        </main>
      }
      renderError={([failure]) => (
        <main>
          <title>{documentTitle}</title>
          <HeaderBar title={title} />
          <div className="er-banner" data-sev="error" role="alert">
            <span>{Loaded.messageOf(failure.error)}</span>
            {recover?.(failure.error) ?? <Button onClick={retry}>Retry</Button>}
          </div>
        </main>
      )}
    >
      {({ page }, { errors }) => (
        <>
          {errors.length > 0 && (
            <p className="er-banner" data-sev="warning" role="status">
              Showing the last known data. Refresh failed.
            </p>
          )}
          {children(page)}
        </>
      )}
    </LoadingBlock>
  );
}
