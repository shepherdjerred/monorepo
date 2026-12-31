import type { ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

/** A round disc with an icon, for a row that has no face or person. */
export function RowIcon(props: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("scout-row-icon", props.className)} aria-hidden="true">
      {props.children}
    </span>
  );
}
