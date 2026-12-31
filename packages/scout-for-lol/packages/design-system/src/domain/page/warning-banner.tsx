import { useId, type ReactNode } from "react";
import { Alert } from "#src/components/alert.tsx";
import { cn } from "#src/lib/cn.ts";

export type WarningBannerProps = {
  /** What is wrong: "Scout can't post in #clash-night". */
  title: ReactNode;
  /** The facts behind it, and what it needs. */
  detail?: ReactNode;
  /** The one thing to do about it: a chip or a link. */
  action?: ReactNode;
  className?: string;
};

/** Something on this page is broken and can be fixed. Announced on arrival. */
export function WarningBanner({
  title,
  detail,
  action,
  className,
}: WarningBannerProps) {
  const id = useId();
  return (
    <Alert
      tone="danger"
      className={cn("scout-warning-banner", className)}
      aria-labelledby={id}
    >
      <div className="scout-warning-banner__row">
        <div className="scout-warning-banner__text">
          <b id={id}>{title}</b>
          {detail === undefined ? null : <span>{detail}</span>}
        </div>
        {action === undefined ? null : (
          <div className="scout-warning-banner__action">{action}</div>
        )}
      </div>
    </Alert>
  );
}
