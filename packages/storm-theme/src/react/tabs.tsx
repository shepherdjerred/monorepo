import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { useEffect, useRef, type ReactNode } from "react";
import { StormLink } from "./link.tsx";

export type TabItem<Id extends string = string> = {
  readonly id: Id;
  readonly label: ReactNode;
  /** Decorative. */
  readonly icon?: ReactNode;
};

export type TabLink<Id extends string = string> = TabItem<Id> & {
  readonly href: string;
};

type SharedProps<Id extends string> = {
  /** Names the set, such as "Player sections". */
  readonly label: string;
  readonly current: NoInfer<Id>;
};

export type TabsProps<Id extends string = string> = SharedProps<Id> &
  (
    | {
        /** Every section has its own address: a navigation list of links. */
        readonly items: readonly TabLink<Id>[];
        readonly onChange?: never;
        readonly children?: never;
      }
    | {
        /** One page swaps its content: keyboard tabs and their panel. */
        readonly items: readonly (TabItem<Id> & { readonly href?: never })[];
        readonly onChange: (id: Id) => void;
        /** The content of the current tab. */
        readonly children: ReactNode;
      }
  );

function TabContent({ label, icon }: TabItem): ReactNode {
  return (
    <>
      {icon === undefined ? null : (
        <span className="stormIcon" aria-hidden="true">
          {icon}
        </span>
      )}
      {label}
    </>
  );
}

/** Scrolls the strip, never the page, so the current tab is in view. */
function useCurrentInView(current: string) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = strip.current;
    const tab = element?.querySelector<HTMLElement>(
      '[aria-current="page"], [aria-selected="true"]',
    );
    if (element === null || tab === null || tab === undefined) return;
    const outer = element.getBoundingClientRect();
    const inner = tab.getBoundingClientRect();
    if (inner.left < outer.left) element.scrollLeft += inner.left - outer.left;
    else if (inner.right > outer.right)
      element.scrollLeft += inner.right - outer.right;
  }, [current]);
  return strip;
}

export function Tabs<const Id extends string>(props: TabsProps<Id>): ReactNode {
  const { label, current, items } = props;
  const strip = useCurrentInView(current);
  if (props.onChange === undefined)
    return (
      <nav aria-label={label}>
        <div ref={strip} className="stormTabs">
          {props.items.map((item) => (
            <StormLink
              key={item.id}
              className="stormTab"
              href={item.href}
              aria-current={item.id === current ? "page" : undefined}
            >
              <TabContent {...item} />
            </StormLink>
          ))}
        </div>
      </nav>
    );
  const { onChange, children } = props;
  return (
    <BaseTabs.Root
      value={current}
      onValueChange={(value: unknown) => {
        const next = items.find((item) => item.id === value);
        if (next !== undefined) onChange(next.id);
      }}
    >
      <BaseTabs.List
        ref={strip}
        className="stormTabs"
        aria-label={label}
        activateOnFocus
      >
        {items.map((item) => (
          <BaseTabs.Tab key={item.id} className="stormTab" value={item.id}>
            <TabContent {...item} />
          </BaseTabs.Tab>
        ))}
      </BaseTabs.List>
      <BaseTabs.Panel className="stormTabPanel" value={current}>
        {children}
      </BaseTabs.Panel>
    </BaseTabs.Root>
  );
}
