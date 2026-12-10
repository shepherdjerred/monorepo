import { Banner, Button, HeaderBar, State } from "@shepherdjerred/console-ui";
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
        <main id="main">
          <title>{documentTitle}</title>
          <HeaderBar titleId="main-heading" title={title} />
          <State kind="loading">{loading}</State>
        </main>
      }
      renderError={([failure]) => (
        <main id="main">
          <title>{documentTitle}</title>
          <HeaderBar titleId="main-heading" title={title} />
          <State
            kind="error"
            action={
              recover?.(failure.error) ?? <Button onClick={retry}>Retry</Button>
            }
          >
            {Loaded.messageOf(failure.error)}
          </State>
        </main>
      )}
    >
      {({ page }, { errors }) => (
        <>
          {errors.length > 0 && (
            <Banner severity="warning" role="status">
              Showing the last known data. Refresh failed.
            </Banner>
          )}
          {children(page)}
        </>
      )}
    </LoadingBlock>
  );
}
