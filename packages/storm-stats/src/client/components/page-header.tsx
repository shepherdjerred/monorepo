import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * The shell's title slot: a forum `.p-body-header`-style panel above the page
 * panel, inside `main`. Null when nothing hosts one (static rendering), where
 * the header stays in place in the page.
 */
export const PageHeaderSlotContext = createContext<HTMLElement | null>(null);

/** The page's title block (its h1, description and page-level meta). */
export function PageHeader({ children }: { readonly children: ReactNode }) {
  const slot = useContext(PageHeaderSlotContext);
  const header = <div className="page-header">{children}</div>;
  return slot === null ? header : createPortal(header, slot);
}
