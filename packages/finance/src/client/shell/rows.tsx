/** A line with something on the left and a figure on the right. */

import type { DetailSearch } from "@shepherdjerred/finance/client/search.ts";
import type { ReactNode } from "react";
import { DetailLink } from "./detail.tsx";

export function Row({
  title,
  note,
  value,
  opens,
}: {
  readonly title: ReactNode;
  readonly note?: ReactNode;
  readonly value?: ReactNode;
  readonly opens?: Partial<DetailSearch> | undefined;
}) {
  const content = (
    <>
      <span className="row-left">
        <span className="row-title">{title}</span>
        {note === undefined ? null : <span className="row-note">{note}</span>}
      </span>
      {value === undefined ? null : <span className="row-value">{value}</span>}
    </>
  );
  return opens === undefined ? (
    <div className="row">{content}</div>
  ) : (
    <DetailLink detail={opens} className="row">
      {content}
    </DetailLink>
  );
}
