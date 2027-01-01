import "katex/dist/katex.min.css";
import type { SourceUrlPart } from "@shepherdjerred/iris-protocol/messages";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  isValidElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { splitMarkdownBlocks } from "#src/markdown/block-scanner.ts";
import { ChartBlock } from "#src/markdown/chart-block.tsx";
import {
  buildCitationMap,
  CitationLink,
  normalizeCitationUrl,
  type CitationEntry,
} from "#src/markdown/citation-link.tsx";
import { stripCitationParentheses } from "#src/markdown/citation-parens.ts";
import { CodeBlockChrome } from "#src/markdown/code-block-chrome.tsx";
import { parseFirstPartyLink } from "#src/markdown/first-party-links.ts";
import { healStreamingMarkdownTail } from "#src/markdown/heal-tail.ts";
import { MapBlock } from "#src/markdown/map-block.tsx";
import { preprocessMathDelimiters } from "#src/markdown/math-preprocess.ts";
import { MermaidBlock } from "#src/markdown/mermaid-block.tsx";
import { remarkSoftBreaks } from "#src/markdown/remark-soft-breaks.ts";
import { remarkVisibleHtml } from "#src/markdown/remark-visible-html.ts";
import {
  highlightCodeLines,
  plainCodeLines,
} from "#src/markdown/shiki-highlight.ts";
import { MarkdownTableView } from "#src/markdown/table-view.tsx";

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const LANG_RE = /language-([\w-]+)/u;

export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed === "" || trimmed.startsWith("#")) return trimmed;
  try {
    const parsed = new URL(trimmed, "https://iris.invalid");
    return SAFE_PROTOCOLS.has(parsed.protocol) ? trimmed : "";
  } catch {
    return "";
  }
}

function extractNodeText(children: unknown): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map((child) => extractNodeText(child)).join("");
  }
  if (isValidElement<{ readonly children?: ReactNode }>(children)) {
    return extractNodeText(children.props.children);
  }
  return "";
}

function CodeBlockView({
  code,
  language,
}: {
  readonly code: string;
  readonly language: string | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    },
    [],
  );

  const highlightQuery = useQuery({
    queryKey: ["iris-shiki", language ?? "text", code],
    queryFn: () => highlightCodeLines(code, language),
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
  });

  const lines = highlightQuery.data ?? plainCodeLines(code);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard API may be unavailable or denied in this context.
    }
  };

  return (
    <CodeBlockChrome
      language={language}
      lines={lines}
      copied={copied}
      wrapped={wrapped}
      onToggleWrap={() => {
        setWrapped((prev) => !prev);
      }}
      onCopy={() => {
        void handleCopy();
      }}
    />
  );
}

function renderMarkdownLink({
  href,
  children,
  citationMap,
}: {
  readonly href: string | undefined;
  readonly children: ReactNode;
  readonly citationMap: ReadonlyMap<string, CitationEntry> | undefined;
}): ReactNode {
  const safeHref = href === undefined ? "" : sanitizeMarkdownUrl(href);
  if (safeHref === "") return <span>{children}</span>;
  const fp = parseFirstPartyLink(safeHref);
  if (fp !== null) {
    const text = extractNodeText(children).trim();
    const isRawUrlText =
      text === "" ||
      text === safeHref ||
      text.startsWith("https://") ||
      text.startsWith("http://");
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="iris-fp-chip"
        data-service={fp.service}
        data-iris-tooltip={safeHref}
      >
        <span className="iris-fp-chip-badge">{fp.serviceLabel}</span>
        <span className="iris-fp-chip-label">
          {isRawUrlText ? fp.key : children}
        </span>
      </a>
    );
  }
  const citation =
    citationMap !== undefined && citationMap.size > 0
      ? citationMap.get(normalizeCitationUrl(safeHref))
      : undefined;
  if (citation !== undefined) {
    return (
      <CitationLink safeHref={safeHref} entry={citation}>
        {children}
      </CitationLink>
    );
  }
  return (
    <a href={safeHref} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function renderCodeFenceBlock(
  children: ReactNode,
  streamingBlock: boolean,
): ReactNode {
  if (
    isValidElement<{
      readonly className?: string;
      readonly children?: ReactNode;
    }>(children)
  ) {
    const text = extractNodeText(children.props.children).replace(/\n$/u, "");
    const langMatch =
      typeof children.props.className === "string"
        ? LANG_RE.exec(children.props.className)
        : null;
    const lang = langMatch?.[1];
    const lower = lang?.toLowerCase();
    if (lower === "mermaid" || lower === "mmd") {
      return <MermaidBlock code={text} streaming={streamingBlock} />;
    }
    if (lower === "chart") {
      return <ChartBlock code={text} streaming={streamingBlock} />;
    }
    if (lower === "map") {
      return <MapBlock code={text} streaming={streamingBlock} />;
    }
    if (lower === "geojson") {
      return <MapBlock code={text} streaming={streamingBlock} isGeoJson />;
    }
    return <CodeBlockView code={text} language={lang} />;
  }
  const fallbackText = extractNodeText(children).replace(/\n$/u, "");
  return <CodeBlockView code={fallbackText} language={undefined} />;
}

export const MARKDOWN_COMPONENTS: Components = {
  a({ href, children }) {
    return renderMarkdownLink({ href, children, citationMap: undefined });
  },
  table({ children }) {
    return <MarkdownTableView>{children}</MarkdownTableView>;
  },
  pre({ children }) {
    return renderCodeFenceBlock(children, false);
  },
  code({ children }) {
    return <code className="iris-inline-code">{children}</code>;
  },
};

export function createMarkdownComponents(
  citationMap: ReadonlyMap<string, CitationEntry>,
  streamingBlock = false,
): Components {
  return {
    ...MARKDOWN_COMPONENTS,
    pre({ children }) {
      return renderCodeFenceBlock(children, streamingBlock);
    },
    a({ href, children }) {
      return renderMarkdownLink({ href, children, citationMap });
    },
    p({ children }) {
      return (
        <p>
          {stripCitationParentheses(children, citationMap, sanitizeMarkdownUrl)}
        </p>
      );
    },
    li({ children, className }) {
      return (
        <li className={className}>
          {stripCitationParentheses(children, citationMap, sanitizeMarkdownUrl)}
        </li>
      );
    },
    td({ children }) {
      return (
        <td>
          {stripCitationParentheses(children, citationMap, sanitizeMarkdownUrl)}
        </td>
      );
    },
    th({ children }) {
      return (
        <th>
          {stripCitationParentheses(children, citationMap, sanitizeMarkdownUrl)}
        </th>
      );
    },
  };
}

export const MARKDOWN_REMARK_PLUGINS: NonNullable<
  ComponentProps<typeof ReactMarkdown>["remarkPlugins"]
> = [
  [remarkGfm, { singleTilde: false }],
  [remarkMath, { singleDollarTextMath: false }],
  remarkVisibleHtml,
];

export const MARKDOWN_REMARK_PLUGINS_WITH_BREAKS: NonNullable<
  ComponentProps<typeof ReactMarkdown>["remarkPlugins"]
> = [...MARKDOWN_REMARK_PLUGINS, remarkSoftBreaks];

export const MARKDOWN_REHYPE_PLUGINS: ComponentProps<
  typeof ReactMarkdown
>["rehypePlugins"] = [
  [rehypeKatex, { strict: false, throwOnError: false, trust: false }],
];

const DISALLOWED_ELEMENTS: string[] = ["img"];

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  components,
  remarkPlugins,
}: {
  readonly content: string;
  readonly components: Components;
  readonly remarkPlugins: NonNullable<
    ComponentProps<typeof ReactMarkdown>["remarkPlugins"]
  >;
}) {
  const prepared = useMemo(() => preprocessMathDelimiters(content), [content]);
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
      components={components}
      urlTransform={sanitizeMarkdownUrl}
      skipHtml
      disallowedElements={DISALLOWED_ELEMENTS}
    >
      {prepared}
    </ReactMarkdown>
  );
});

export function SafeMarkdown({
  content,
  streaming = false,
  keyPrefix,
  sources,
  preserveLineBreaks = false,
}: {
  readonly content: string;
  readonly streaming?: boolean;
  readonly keyPrefix: string;
  readonly sources?: readonly SourceUrlPart[] | undefined;
  readonly preserveLineBreaks?: boolean;
}): ReactNode {
  const citationMap = useMemo(() => buildCitationMap(sources), [sources]);
  const components = useMemo(
    () =>
      citationMap.size === 0
        ? MARKDOWN_COMPONENTS
        : createMarkdownComponents(citationMap),
    [citationMap],
  );
  const streamingComponents = useMemo(
    () =>
      citationMap.size === 0
        ? {
            ...MARKDOWN_COMPONENTS,
            pre({ children }: { readonly children?: ReactNode }) {
              return renderCodeFenceBlock(children, true);
            },
          }
        : createMarkdownComponents(citationMap, true),
    [citationMap],
  );
  const remarkPlugins = preserveLineBreaks
    ? MARKDOWN_REMARK_PLUGINS_WITH_BREAKS
    : MARKDOWN_REMARK_PLUGINS;

  const keyedBlocks = useMemo(() => {
    const rawBlocks = splitMarkdownBlocks(content);
    const result: { readonly key: string; readonly block: string }[] = [];
    let offset = 0;
    for (const block of rawBlocks) {
      result.push({ key: `${keyPrefix}-off-${String(offset)}`, block });
      offset += block.length + 2;
    }
    return result;
  }, [content, keyPrefix]);

  return (
    <div className="iris-markdown">
      {keyedBlocks.map((entry, idx) => {
        const isTail = idx === keyedBlocks.length - 1;
        const isStreamingTail = streaming && isTail;
        const rendered = isStreamingTail
          ? healStreamingMarkdownTail(entry.block)
          : entry.block;
        return (
          <MarkdownBlock
            key={entry.key}
            content={rendered}
            components={isStreamingTail ? streamingComponents : components}
            remarkPlugins={remarkPlugins}
          />
        );
      })}
    </div>
  );
}
