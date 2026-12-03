import { Children, Fragment, isValidElement, type ReactNode } from "react";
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
 * Labelled values as console-ui's full-bleed `DescriptionList`. Labels are
 * unique within a list.
 */
export function Facts({
  children,
  layout = "grid",
}: {
  children: ReactNode;
  /** `rail` stacks the facts in one column, for a narrow place. */
  layout?: "grid" | "rail";
}) {
  const items: DescriptionItem[] = facts(children).map((child) => {
    const { label, mono = false, wide = false, children: value } = child.props;
    return { label, value, mono, wide };
  });
  return <DescriptionList items={items} layout={layout} />;
}

/** The `Fact`s among `children`, a fragment's included, so a group can be left out with `&&`. */
function facts(children: ReactNode): React.ReactElement<FactProps>[] {
  return Children.toArray(children).flatMap((child) => {
    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      child.type === Fragment
    )
      return facts(child.props.children);
    if (!isValidElement<FactProps>(child) || child.type !== Fact)
      throw new Error("Facts holds only Fact children, or nothing");
    return [child];
  });
}
