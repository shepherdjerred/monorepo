import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";

export function PageTitle({
  title,
  action,
  children,
}: {
  readonly title: string;
  /** Beside the title, or under it on phones. */
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <Panel>
      <div className="accountPageTitle">
        <div>
          <h1>{title}</h1>
          {children}
        </div>
        {action}
      </div>
    </Panel>
  );
}

export function LoadingState({ children }: { readonly children: ReactNode }) {
  return (
    <Panel>
      <p role="status">{children}</p>
    </Panel>
  );
}

export function ErrorState({
  children,
  onRetry,
}: {
  readonly children: ReactNode;
  readonly onRetry: () => void;
}) {
  return (
    <Panel>
      <div className="accountNotice" role="alert">
        <p>{children}</p>
        <button type="button" className="accountButton" onClick={onRetry}>
          Try again
        </button>
      </div>
    </Panel>
  );
}
