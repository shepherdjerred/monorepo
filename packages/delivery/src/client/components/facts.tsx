import { Children, isValidElement, type ReactNode } from "react";
import {
  DescriptionList,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";

type FactProps = {
  label: string;
  mono?: boolean;
  /** Takes a row of its own in the grid, for a long value. */
  wide?: boolean;
  children: ReactNode;
};

/**
 * One labelled value in a `Facts` list; `mono` sets an identifier in
 * monospace. It renders nothing itself: `Facts` reads it as an item of
 * console-ui's `DescriptionList`, so a fact can be left out with `&&`.
 */
export function Fact(_props: FactProps): null {
  return null;
}

/**
 * Labelled values as console-ui's `DescriptionList`. Labels are unique within
 * a list. `bleed` says what the list sits in so its gutter lines up: `panel`
 * runs across a panel's padding, `inline` stays inside what holds it.
 */
export function Facts({
  children,
  bleed = "panel",
  layout = "grid",
}: {
  children: ReactNode;
  bleed?: "panel" | "inline";
  /** `rail` stacks the facts in one column, for a narrow place. */
  layout?: "grid" | "rail";
}) {
  const items: DescriptionItem[] = Children.toArray(children).map((child) => {
    if (!isValidElement<FactProps>(child) || child.type !== Fact)
      throw new Error("Facts holds only Fact children, or nothing");
    const { label, mono = false, wide = false, children: value } = child.props;
    return { label, value, mono, wide };
  });
  const list = <DescriptionList items={items} layout={layout} />;
  return bleed === "inline" ? list : <div className="bleed-panel">{list}</div>;
}
