import type { ComponentPropsWithoutRef, ReactNode } from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
} from "react-markdown";
import remarkGfm from "remark-gfm";

export type MarkdownComponents = Partial<Components>;
export type MarkdownExtraProps = Pick<ExtraProps, "node">;

type PluggableList = NonNullable<
  ComponentPropsWithoutRef<typeof ReactMarkdown>["remarkPlugins"]
>;

export type MarkdownProps = {
  /** Markdown source text to render. */
  readonly children: string;
  /** Optional wrapper class name. When omitted, renders without an extra wrapper element. */
  readonly className?: string | undefined;
  /** Extra remark plugins appended after `remarkGfm`. */
  readonly remarkPlugins?: PluggableList | undefined;
  /** Component overrides merged on top of the safe console defaults. */
  readonly components?: MarkdownComponents | undefined;
  /** Fallback text rendered when `children` is empty or whitespace-only. */
  readonly emptyText?: string | undefined;
};

/**
 * Returns `href` when it is a safe relative path (`/…`, `#…`) or `http:`/`https:` URL;
 * otherwise returns `null` so unsafe protocols (`javascript:`, `data:`, etc.) are not linked.
 */
export function safeMarkdownHref(href: string | undefined): string | null {
  if (href === undefined || href === "") return null;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  if (href.startsWith("#")) return href;
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function FocusablePre({
  node: _node,
  children,
  ...props
}: ComponentPropsWithoutRef<"pre"> & ExtraProps): React.JSX.Element {
  return (
    <pre tabIndex={0} {...props}>
      {children}
    </pre>
  );
}

function SafeMarkdownLink({
  href,
  children,
}: {
  readonly href?: string | undefined;
  readonly children?: ReactNode;
}): React.JSX.Element {
  const safe = safeMarkdownHref(href);
  if (safe === null) {
    return <span>{children}</span>;
  }
  const internal = safe.startsWith("/") || safe.startsWith("#");
  return (
    <a href={safe} rel="noreferrer" target={internal ? undefined : "_blank"}>
      {children}
    </a>
  );
}

const DEFAULT_REMARK_PLUGINS: PluggableList = [remarkGfm];

const DEFAULT_COMPONENTS: MarkdownComponents = {
  a: SafeMarkdownLink,
  pre: FocusablePre,
};

/**
 * Shared GFM Markdown renderer for operator consoles.
 *
 * Includes `remark-gfm`, keyboard-focusable `<pre>` blocks, and safe external/internal
 * link handling by default. Callers can pass extra `remarkPlugins` or override `components`.
 */
export function Markdown({
  children,
  className,
  remarkPlugins,
  components,
  emptyText,
}: MarkdownProps): React.JSX.Element {
  if (emptyText !== undefined && children.trim() === "") {
    return <p className="ui-muted">{emptyText}</p>;
  }
  const plugins =
    remarkPlugins === undefined || remarkPlugins.length === 0
      ? DEFAULT_REMARK_PLUGINS
      : [remarkGfm, ...remarkPlugins];
  const mergedComponents =
    components === undefined
      ? DEFAULT_COMPONENTS
      : { ...DEFAULT_COMPONENTS, ...components };
  const rendered = (
    <ReactMarkdown remarkPlugins={plugins} components={mergedComponents}>
      {children}
    </ReactMarkdown>
  );
  return className === undefined ? (
    rendered
  ) : (
    <div className={className}>{rendered}</div>
  );
}
