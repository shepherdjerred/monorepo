import {
  createContext,
  useContext,
  type ComponentProps,
  type ReactNode,
} from "react";

/** Renders an `<a href>` and passes every other prop to it. */
export type StormLinkComponent = (props: ComponentProps<"a">) => ReactNode;

function PlainLink(props: ComponentProps<"a">): ReactNode {
  return <a {...props} />;
}

const LinkContext = createContext<StormLinkComponent>(PlainLink);

/**
 * Makes every `href` in the parts below use the site's router link instead of
 * a plain `<a>`. Optional: without it, links load a new page.
 */
export function StormLinkProvider({
  link,
  children,
}: {
  readonly link: StormLinkComponent;
  readonly children: ReactNode;
}): ReactNode {
  return <LinkContext value={link}>{children}</LinkContext>;
}

export function StormLink(props: ComponentProps<"a">): ReactNode {
  const Link = useContext(LinkContext);
  return <Link {...props} />;
}
