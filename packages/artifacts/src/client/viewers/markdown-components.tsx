import {
  BugIcon,
  CircleDotIcon,
  GitPullRequestIcon,
  InfoIcon,
  LightbulbIcon,
  MessagesSquareIcon,
  MessageSquareWarningIcon,
  OctagonAlertIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { createElement, useContext } from "react";
import type { Components, ExtraProps } from "react-markdown";
import type { LineRange } from "#client/lib/doc-diff.ts";
import { CodeBlock } from "./code-block.tsx";
import { DecisionBlock } from "./decision/decision-block.tsx";
import { markdownEntity } from "./markdown/entity-link.ts";
import { MarkdownRenderContext } from "./markdown/render-context.ts";
import { withWorkbookEmbed } from "./markdown/workbook-block.tsx";
import { MermaidBlock } from "./mermaid-block.tsx";
import type { CalloutKind } from "./remark-admonitions.ts";

const PROTOCOL = /^[a-z][a-z0-9+.-]*:|^\/\//iu;

const ENTITY_ICONS = {
  "pull-request": GitPullRequestIcon,
  "tracker-issue": CircleDotIcon,
  "forum-thread": MessagesSquareIcon,
  error: BugIcon,
};

type HastElement = NonNullable<ExtraProps["node"]>;
type HastChild = HastElement["children"][number];

function overlapsRanges(
  node: ExtraProps["node"],
  ranges: readonly LineRange[],
): boolean {
  const pos = node?.position;
  return (
    pos !== undefined &&
    ranges.some(
      (range) => pos.start.line <= range.end && pos.end.line >= range.start,
    )
  );
}

function withFlashClass(
  existing: string | undefined,
  active: boolean,
): string | undefined {
  if (!active) return existing;
  return existing === undefined || existing === ""
    ? "ar-md-delta-flash"
    : `${existing} ar-md-delta-flash`;
}

function classNamesOf(className: unknown): string[] {
  if (typeof className === "string") {
    return className.split(/\s+/u).filter(Boolean);
  }
  if (Array.isArray(className)) {
    return className.flatMap((item) =>
      typeof item === "string" ? [item] : [],
    );
  }
  return [];
}

function extractChildText(node: HastChild): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") {
    return node.children.map((child) => extractChildText(child)).join("");
  }
  return "";
}

function extractCodeBlock(
  node: ExtraProps["node"],
): { code: string; language: string | undefined } | null {
  if (node === undefined) return null;
  for (const child of node.children) {
    if (child.type === "element" && child.tagName === "code") {
      const langClass = classNamesOf(child.properties.className).find((cls) =>
        cls.startsWith("language-"),
      );
      return {
        code: extractChildText(child).replace(/\n$/u, ""),
        language:
          langClass === undefined
            ? undefined
            : langClass.slice("language-".length),
      };
    }
  }
  return null;
}

/**
 * Where a markdown reference points. An absolute URL is external; a relative
 * one resolves against the document inside the content prefix and is refused
 * when it climbs out of it.
 */
export function resolveReference(
  reference: string,
  documentUrl: string,
  prefix: string,
): { kind: "external"; href: string } | { kind: "local"; href: string } | null {
  if (PROTOCOL.test(reference)) {
    try {
      const url = new URL(reference, "https://invalid.example");
      return url.protocol === "http:" || url.protocol === "https:"
        ? { kind: "external", href: url.href }
        : null;
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(reference, documentUrl);
    return url.href.startsWith(prefix)
      ? { kind: "local", href: url.href }
      : null;
  } catch {
    return null;
  }
}

function CalloutIcon({
  kind,
}: {
  readonly kind: CalloutKind;
}): React.JSX.Element {
  switch (kind) {
    case "note":
      return <InfoIcon aria-hidden="true" size={14} />;
    case "tip":
      return <LightbulbIcon aria-hidden="true" size={14} />;
    case "important":
      return <MessageSquareWarningIcon aria-hidden="true" size={14} />;
    case "warning":
      return <TriangleAlertIcon aria-hidden="true" size={14} />;
    case "caution":
      return <OctagonAlertIcon aria-hidden="true" size={14} />;
  }
}

function asCalloutKind(value: unknown): CalloutKind | null {
  switch (value) {
    case "note":
    case "tip":
    case "important":
    case "warning":
    case "caution":
      return value;
    default:
      return null;
  }
}

function makeFlashElement<K extends keyof React.JSX.IntrinsicElements>(tag: K) {
  return function FlashBlock({
    node,
    className,
    ...rest
  }: React.ComponentPropsWithoutRef<K> & ExtraProps): React.JSX.Element {
    const { ranges } = useContext(MarkdownRenderContext);
    const active = overlapsRanges(node, ranges);
    return createElement(tag, {
      ...rest,
      className: withFlashClass(
        typeof className === "string" ? className : undefined,
        active,
      ),
      "data-delta-flash": active ? "true" : undefined,
    });
  };
}

function MarkdownLink({
  href,
  children,
}: React.ComponentPropsWithoutRef<"a">): React.JSX.Element {
  const { documentUrl, prefix } = useContext(MarkdownRenderContext);
  if (href?.startsWith("#") === true) {
    return <a href={href}>{children}</a>;
  }
  if (documentUrl === null || prefix === null) {
    return <span>{children}</span>;
  }
  const target =
    href === undefined ? null : resolveReference(href, documentUrl, prefix);
  if (target === null) return <span>{children}</span>;
  const entity =
    href !== undefined && target.kind === "external"
      ? markdownEntity(href)
      : null;
  if (entity !== null) {
    const Icon = ENTITY_ICONS[entity.kind];
    const sourceText =
      typeof children === "string" && children === href ? children : undefined;
    return (
      <a
        className="ar-md-entity"
        data-entity-kind={entity.kind}
        data-entity-source={sourceText}
        href={target.href}
        target="_blank"
        rel="noreferrer noopener"
      >
        <Icon aria-hidden="true" />
        {sourceText === undefined ? children : entity.label}
      </a>
    );
  }
  return (
    <a href={target.href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

function MarkdownImage({
  src,
  alt,
}: React.ComponentPropsWithoutRef<"img">): React.JSX.Element {
  const { documentUrl, prefix, onViewChange, commentMode, onOpenLightbox } =
    useContext(MarkdownRenderContext);
  if (documentUrl === null || prefix === null) {
    return <span>{alt ?? "Image"}</span>;
  }
  const target =
    src === undefined ? null : resolveReference(src, documentUrl, prefix);
  if (target === null) return <span>{alt ?? "Image"}</span>;
  // Remote images are links: loading one would tell its host a reviewer is reading.
  return target.kind === "external" ? (
    <a href={target.href} target="_blank" rel="noreferrer noopener">
      {alt === undefined || alt === "" ? target.href : alt}
    </a>
  ) : (
    <img
      src={target.href}
      alt={alt ?? ""}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="ar-md-zoomable-img"
      data-zoomable={!commentMode}
      onLoad={onViewChange}
      onClick={() => {
        if (!commentMode) {
          onOpenLightbox({
            kind: "image",
            src: target.href,
            alt: alt ?? "",
            title: alt !== undefined && alt !== "" ? alt : "Image",
          });
        }
      }}
    />
  );
}

function MarkdownPre({
  node,
  className,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"pre"> & ExtraProps): React.JSX.Element {
  const { ranges, onViewChange, commentMode, state, onOpenLightbox } =
    useContext(MarkdownRenderContext);
  const active = overlapsRanges(node, ranges);
  const extracted = extractCodeBlock(node);
  if (extracted !== null) {
    const lang = extracted.language?.toLowerCase();
    if (lang === "mermaid") {
      return (
        <MermaidBlock
          code={extracted.code}
          onRendered={onViewChange}
          commentMode={commentMode}
          onZoom={(svgHtml) => {
            onOpenLightbox({
              kind: "svg",
              html: svgHtml,
              title: "Diagram",
            });
          }}
          deltaFlash={active}
        />
      );
    }
    if (lang === "decision") {
      return (
        <DecisionBlock
          code={extracted.code}
          state={state}
          commentMode={commentMode}
          deltaFlash={active}
        />
      );
    }
    return (
      <CodeBlock
        code={extracted.code}
        language={extracted.language}
        showLineNumbers
        deltaFlash={active}
        onRendered={onViewChange}
      />
    );
  }
  return (
    <pre
      {...rest}
      className={withFlashClass(className, active)}
      data-delta-flash={active ? "true" : undefined}
    >
      {children}
    </pre>
  );
}

function MarkdownAside({
  node,
  className,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"aside"> & ExtraProps): React.JSX.Element {
  const { ranges } = useContext(MarkdownRenderContext);
  const kind = asCalloutKind(Reflect.get(rest, "data-callout"));
  const active = overlapsRanges(node, ranges);
  if (kind === null) {
    return (
      <aside
        {...rest}
        className={withFlashClass(className, active)}
        data-delta-flash={active ? "true" : undefined}
      >
        {children}
      </aside>
    );
  }
  const rawTitle: unknown = Reflect.get(rest, "data-callout-title");
  const title =
    typeof rawTitle === "string" && rawTitle !== "" ? rawTitle : kind;
  return (
    <aside
      className={withFlashClass("ar-callout", active)}
      data-callout={kind}
      data-testid={`callout-${kind}`}
      aria-label={title}
      data-delta-flash={active ? "true" : undefined}
    >
      <p className="ar-callout-title">
        <CalloutIcon kind={kind} />
        <span>{title}</span>
      </p>
      <div className="ar-callout-body">{children}</div>
    </aside>
  );
}

function MarkdownTable({
  node,
  className,
  children,
  ...rest
}: React.ComponentPropsWithoutRef<"table"> & ExtraProps): React.JSX.Element {
  const { ranges } = useContext(MarkdownRenderContext);
  const active = overlapsRanges(node, ranges);
  return (
    <div
      className={withFlashClass("ar-md-table-wrap", active)}
      data-delta-flash={active ? "true" : undefined}
    >
      <table {...rest} className={className}>
        {children}
      </table>
    </div>
  );
}

/**
 * Module-stable ReactMarkdown components map reading dynamic viewer options
 * from `MarkdownRenderContext`, so live updates, delta flashes, and comment
 * mode toggles reconcile in place without tearing down the DOM or scroll state.
 */
export const MARKDOWN_COMPONENTS: Components = {
  div: withWorkbookEmbed(makeFlashElement("div")),
  a: MarkdownLink,
  img: MarkdownImage,
  pre: MarkdownPre,
  aside: MarkdownAside,
  table: MarkdownTable,
  p: makeFlashElement("p"),
  h1: makeFlashElement("h1"),
  h2: makeFlashElement("h2"),
  h3: makeFlashElement("h3"),
  h4: makeFlashElement("h4"),
  h5: makeFlashElement("h5"),
  h6: makeFlashElement("h6"),
  li: makeFlashElement("li"),
  blockquote: makeFlashElement("blockquote"),
  hr: makeFlashElement("hr"),
};
