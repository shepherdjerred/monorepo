import { Children, isValidElement, type ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type RowListProps = {
  children: ReactNode;
  /** Numbered order matters: renders an `ol`, as for standings. */
  ordered?: boolean;
  /** Names the list when no heading sits above it. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
};

/** A stack of rows, one list item each. */
export function RowList({
  children,
  ordered = false,
  className,
  ...aria
}: RowListProps) {
  const List = ordered ? "ol" : "ul";
  return (
    <List
      {...aria}
      className={cn("scout-row-list scout-row-list--stack", className)}
    >
      {Children.toArray(children).map((child, index) => (
        <li key={isValidElement(child) ? child.key : index}>{child}</li>
      ))}
    </List>
  );
}
