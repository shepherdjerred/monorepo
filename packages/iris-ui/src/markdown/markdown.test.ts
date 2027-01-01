import { isValidElement, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks } from "#src/markdown/block-scanner.ts";
import {
  buildCitationMap,
  CitationLink,
  CitationLinkView,
  normalizeCitationUrl,
} from "#src/markdown/citation-link.tsx";
import { CodeBlockChrome } from "#src/markdown/code-block-chrome.tsx";
import {
  extractFirstPartyLinks,
  parseFirstPartyLink,
} from "#src/markdown/first-party-links.ts";
import { healStreamingMarkdownTail } from "#src/markdown/heal-tail.ts";
import { preprocessMathDelimiters } from "#src/markdown/math-preprocess.ts";
import {
  createMarkdownComponents,
  MARKDOWN_COMPONENTS,
  MARKDOWN_REHYPE_PLUGINS,
  MARKDOWN_REMARK_PLUGINS,
  MARKDOWN_REMARK_PLUGINS_WITH_BREAKS,
  sanitizeMarkdownUrl,
} from "#src/markdown/safe-markdown.tsx";
import {
  highlightCodeLines,
  plainCodeLines,
} from "#src/markdown/shiki-highlight.ts";
import {
  extractTableRows,
  formatCsv,
  formatTsv,
} from "#src/markdown/table-view.tsx";

function serializeReactTree(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child) => serializeReactTree(child)).join("");
  }
  if (isValidElement<{ className?: string; children?: ReactNode }>(node)) {
    const tag = typeof node.type === "string" ? node.type : "Fragment";
    const className =
      typeof node.props.className === "string"
        ? ` class="${node.props.className}"`
        : "";
    const inner = serializeReactTree(node.props.children);
    return `<${tag}${className}>${inner}</${tag}>`;
  }
  return "";
}

function renderMarkdownWithMath(markdown: string): string {
  const prepared = preprocessMathDelimiters(markdown);
  const tree = ReactMarkdown({
    children: prepared,
    remarkPlugins: MARKDOWN_REMARK_PLUGINS,
    rehypePlugins: MARKDOWN_REHYPE_PLUGINS,
    urlTransform: sanitizeMarkdownUrl,
    skipHtml: true,
    disallowedElements: ["img"],
  });
  return serializeReactTree(tree);
}

describe("first-party-links", () => {
  it("parses Tracker issues, Forum threads, Artifacts boards/reviews, and Facet links", () => {
    expect(
      parseFirstPartyLink("https://tracker.tailnet-1a49.ts.net/issues/AI-2472"),
    ).toMatchObject({
      service: "tracker",
      key: "AI-2472",
      previewable: true,
    });
    expect(
      parseFirstPartyLink("https://artifacts.tailnet-1a49.ts.net/b/queue"),
    ).toMatchObject({
      service: "artifacts",
      key: "queue",
      subtitle: "Board",
      previewable: true,
    });
    expect(
      parseFirstPartyLink("https://tasknotes.tailnet-1a49.ts.net/inbox"),
    ).toMatchObject({
      service: "facet",
      serviceLabel: "Facet",
      previewable: false,
    });
    expect(parseFirstPartyLink("https://example.com/issues/AI-1")).toBeNull();
  });

  it("extracts deduplicated 1P links from markdown without trailing punctuation", () => {
    const md =
      "Filed https://tracker.tailnet-1a49.ts.net/issues/AI-2472. Also see [board](https://artifacts.tailnet-1a49.ts.net/b/queue) and https://tracker.tailnet-1a49.ts.net/issues/AI-2472!";
    const extracted = extractFirstPartyLinks(md);
    expect(extracted.map((x) => x.key)).toEqual(["AI-2472", "queue"]);
  });
});

describe("splitMarkdownBlocks", () => {
  it("keeps fenced code blocks intact while splitting top-level paragraphs", () => {
    const md =
      "Intro paragraph.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nOutro.";
    const blocks = splitMarkdownBlocks(md);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toContain("const b = 2;");
  });
});

describe("healStreamingMarkdownTail", () => {
  it("auto-closes dangling bold, fences, and strips incomplete link URLs", () => {
    expect(healStreamingMarkdownTail("Hello **world")).toBe("Hello **world**");
    expect(
      healStreamingMarkdownTail("See [docs](https://example.com/par"),
    ).toBe("See docs");
    expect(healStreamingMarkdownTail("```ts\nconst x = 1;")).toBe(
      "```ts\nconst x = 1;\n```",
    );
  });

  it(
    String.raw`auto-closes unclosed \[ display math mid-stream without breaking closed or code-quoted brackets`,
    () => {
      const healedBracket = healStreamingMarkdownTail(
        "Compute \\[\n\\int_0^1 x^2",
      );
      expect(healedBracket).toBe("Compute \\[\n\\int_0^1 x^2\n\\]");
      expect(renderMarkdownWithMath(healedBracket)).toContain(
        'class="katex-display"',
      );
      expect(healStreamingMarkdownTail(String.raw`\[ \frac{1}{2} \]`)).toBe(
        String.raw`\[ \frac{1}{2} \]`,
      );
      expect(
        healStreamingMarkdownTail(
          "\\[\n\\begin{pmatrix} a \\\\[4pt] b \\end{pmatrix}\n\\]",
        ),
      ).toBe("\\[\n\\begin{pmatrix} a \\\\[4pt] b \\end{pmatrix}\n\\]");
      expect(healStreamingMarkdownTail("Use `\\[` for display math")).toBe(
        "Use `\\[` for display math",
      );
      const healed = healStreamingMarkdownTail("$$E = mc^2");
      expect(healed).toBe("$$E = mc^2\n$$");
      expect(renderMarkdownWithMath(healed)).toContain('class="katex-display"');
    },
  );
});

describe("sanitizeMarkdownUrl", () => {
  it("allows https/http/mailto and blocks script/data URLs", () => {
    expect(sanitizeMarkdownUrl("https://example.com/a")).toBe(
      "https://example.com/a",
    );
    const scriptUrl = ["java", "script:alert(1)"].join("");
    expect(sanitizeMarkdownUrl(scriptUrl)).toBe("");
    expect(sanitizeMarkdownUrl("data:text/html,<script>1</script>")).toBe("");
  });
});

describe("KaTeX math rendering and currency safety", () => {
  it("keeps currency prose as plain text without KaTeX spans", () => {
    const cases = [
      "Using ~$100k and $500k leaves $25k left",
      "Costs $0.0013 per token and $12.50/month",
      "Budget: $50 - $100 or $1,200 to $3,400",
      "Set $PATH and $HOME before running",
      "Spent $50, i.e., fifty dollars ($)",
    ];
    for (const prose of cases) {
      expect(preprocessMathDelimiters(prose)).toBe(prose);
      const rendered = renderMarkdownWithMath(prose);
      expect(rendered).not.toContain('class="katex"');
      expect(rendered).toContain(prose);
    }
  });

  it("renders mixed currency and inline math on the same line safely", () => {
    const md = "Budget is $100 and formula is $x^2 + y^2 = r^2$ (save $25).";
    const rendered = renderMarkdownWithMath(md);
    expect(rendered).toContain("Budget is $100 and formula is ");
    expect(rendered).toContain('class="katex"');
    expect(rendered).toContain("(save $25).");
  });

  it(
    String.raw`renders display math $$E = mc^2$$ and \[ ... \] cleanly`,
    () => {
      const doubleDollar = renderMarkdownWithMath("$$E = mc^2$$");
      expect(doubleDollar).toContain('class="katex-display"');
      expect(doubleDollar).toContain('class="katex"');
      expect(doubleDollar).toContain("E = mc^2");

      const bracketMath = renderMarkdownWithMath(
        String.raw`\[ \int_0^1 x^2 dx \]`,
      );
      expect(bracketMath).toContain('class="katex-display"');
      expect(bracketMath).toContain('class="katex"');
      expect(bracketMath).toContain(String.raw`\int_0^1 x^2 dx`);
    },
  );

  it(
    String.raw`renders inline math \( ... \) and $...$ cleanly without display wrapper`,
    () => {
      const parenMath = renderMarkdownWithMath(
        String.raw`Sum \( \alpha + \beta \).`,
      );
      expect(parenMath).toContain('class="katex"');
      expect(parenMath).not.toContain('class="katex-display"');
      expect(parenMath).toContain(String.raw`\alpha + \beta`);

      const singleDollar = renderMarkdownWithMath(
        String.raw`Circle $x^2 + y^2 = r^2$, $2 + 2 = 4$, $n$-th, and $a\$ + b$.`,
      );
      expect(singleDollar).toContain('class="katex"');
      expect(singleDollar).not.toContain('class="katex-display"');
      expect(singleDollar).toContain("x^2 + y^2 = r^2");
      expect(singleDollar).toContain("2 + 2 = 4");
      expect(singleDollar).toContain(String.raw`a\$ + b`);
    },
  );

  it("handles escaped dollars, tables with currency + math, and invalid LaTeX gracefully", () => {
    const escaped = renderMarkdownWithMath(
      String.raw`Literal \$x\$ stays text`,
    );
    expect(escaped).not.toContain('class="katex"');

    const tableMd = [
      "| Item | Cost | Formula |",
      "| --- | --- | --- |",
      "| Run | $100 to $500 | $E = mc^2$ |",
    ].join("\n");
    const renderedTable = renderMarkdownWithMath(tableMd);
    expect(renderedTable).toContain("$100 to $500");
    expect(renderedTable).toContain('class="katex"');
    expect(renderedTable).toContain("E = mc^2");

    const invalid = renderMarkdownWithMath(String.raw`$$\unknowncmd{x}$$`);
    expect(invalid).toContain('class="katex"');
  });

  it("never modifies code blocks or inline code spans containing math delimiters", () => {
    const fenced = [
      "```ts",
      'const inline = "$x$";',
      String.raw`const block = "\[x\]";`,
      String.raw`const paren = "\(y\)";`,
      'const double = "$$z$$";',
      "```",
    ].join("\n");
    expect(preprocessMathDelimiters(fenced)).toBe(fenced);

    const tildeFenced = "~~~\n$x$ and \\[x\\]\n~~~";
    expect(preprocessMathDelimiters(tildeFenced)).toBe(tildeFenced);

    const inlineCode = "Use `$x$` or `\\[x\\]` or ``\\(y\\)`` in code.";
    expect(preprocessMathDelimiters(inlineCode)).toBe(inlineCode);
  });
});

describe("markdown table export helpers", () => {
  it("extracts trimmed cell rows from a table-like structure", () => {
    const rows = extractTableRows({
      rows: [
        { cells: [{ textContent: " Name " }, { textContent: "Amount\n" }] },
        { cells: [{ textContent: "Alice" }, { textContent: null }] },
      ],
    });
    expect(rows).toEqual([
      ["Name", "Amount"],
      ["Alice", ""],
    ]);
  });

  it("formats RFC 4180 CSV escaping commas, quotes, and newlines", () => {
    const csv = formatCsv([
      ["Metric", "Notes", "Value"],
      ['Q1, "Actual"', "Line 1\nLine 2", "$500"],
      ["Plain", "Has\r\nCRLF", "100"],
    ]);
    expect(csv).toBe(
      [
        "Metric,Notes,Value",
        '"Q1, ""Actual""","Line 1\nLine 2",$500',
        'Plain,"Has\r\nCRLF",100',
      ].join("\r\n"),
    );
  });

  it("formats TSV escaping embedded tabs and newlines for spreadsheet paste", () => {
    const tsv = formatTsv([
      ["Metric", "Notes", "Value"],
      ["A\tB", "Line 1\nLine 2", "$500"],
      ["C", "Win\r\nLine", 'Say "hi", ok'],
    ]);
    expect(tsv).toBe(
      [
        "Metric\tNotes\tValue",
        "A B\tLine 1 Line 2\t$500",
        'C\tWin Line\tSay "hi", ok',
      ].join("\n"),
    );
  });
});

describe("web citation helpers", () => {
  it("normalizes citation URLs by stripping hashes, tracking params, and non-root trailing slashes", () => {
    expect(
      normalizeCitationUrl(
        "  https://Example.COM/docs/guide/?utm_source=search&UTM_CAMPAIGN=fall&id=42&fbclid=abc&gclid=xyz&mc_cid=1&mc_eid=2&ref_src=tw#intro  ",
      ),
    ).toBe("https://example.com/docs/guide?id=42");

    expect(normalizeCitationUrl("https://example.com")).toBe(
      "https://example.com/",
    );
    expect(normalizeCitationUrl("https://example.com/")).toBe(
      "https://example.com/",
    );
    expect(normalizeCitationUrl("https://example.com/a/b///")).toBe(
      "https://example.com/a/b",
    );
    expect(normalizeCitationUrl("not a url")).toBe("not a url");
  });

  it("builds a deduped citation map rejecting unsafe schemes and extracting domains", () => {
    expect(buildCitationMap(undefined).size).toBe(0);
    expect(buildCitationMap([]).size).toBe(0);

    const scriptUrl = ["java", "script:alert(1)"].join("");
    const map = buildCitationMap([
      {
        type: "source_url",
        partId: "s1",
        url: "https://www.React.dev/reference/react/useId/?utm_source=iris#params",
        title: "  useId – React  ",
      },
      {
        type: "source_url",
        partId: "s2",
        url: "https://www.react.dev/reference/react/useId",
        title: "Duplicate should lose",
      },
      {
        type: "source_url",
        partId: "s3",
        url: "http://docs.example.org/api/",
        title: "   ",
      },
      { type: "source_url", partId: "s4", url: scriptUrl, title: "Unsafe" },
      { type: "source_url", partId: "s5", url: "data:text/html,<b>hi</b>" },
      { type: "source_url", partId: "s6", url: "mailto:user@example.com" },
    ]);

    expect(map.size).toBe(2);
    const reactKey = normalizeCitationUrl(
      "https://www.react.dev/reference/react/useId#usage",
    );
    expect(map.get(reactKey)).toEqual({
      href: "https://www.react.dev/reference/react/useId",
      domain: "react.dev",
      title: "useId – React",
    });
    expect(map.get("http://docs.example.org/api")).toEqual({
      href: "http://docs.example.org/api",
      domain: "docs.example.org",
      title: "docs.example.org",
    });
  });
});

function collectElements(
  node: unknown,
  out: ReactElement<Record<string, unknown>>[] = [],
): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  if (isValidElement<Record<string, unknown>>(node)) {
    out.push(node);
    collectElements(node.props["children"], out);
  }
  return out;
}

function expandMarkdownTree(node: unknown, components: Components): ReactNode {
  if (node === null || node === undefined || typeof node === "boolean") {
    return node;
  }
  if (typeof node === "string" || typeof node === "number") {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((child) => expandMarkdownTree(child, components));
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (typeof node.type === "function") {
    const fn = node.type;
    if (
      fn === components.p ||
      fn === components.li ||
      fn === components.td ||
      fn === components.th ||
      fn === components.a ||
      fn === components.pre ||
      fn === components.code
    ) {
      const rendered: unknown = Reflect.apply(fn, undefined, [node.props]);
      return expandMarkdownTree(rendered, components);
    }
    return node;
  }
  return {
    ...node,
    props: {
      ...node.props,
      children: expandMarkdownTree(node.props["children"], components),
    },
  };
}

function extractPlainText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((c) => extractPlainText(c)).join("");
  if (isValidElement<Record<string, unknown>>(node)) {
    return extractPlainText(node.props["children"]);
  }
  return "";
}

function noop(): void {
  // No-op callback for stateless component rendering tests.
}

describe("shiki blank-line normalization", () => {
  it("matches plainCodeLines line count and emits non-empty span arrays for blank lines", async () => {
    const sample = "const a = 1;\n\nconst b = 2;\n\n\nreturn a + b;";
    const plain = plainCodeLines(sample);
    const highlighted = await highlightCodeLines(sample, "ts");

    expect(highlighted).toHaveLength(plain.length);
    for (const [idx, line] of highlighted.entries()) {
      expect(line.lineNumber).toBe(idx + 1);
      expect(line.spans.length).toBeGreaterThan(0);
    }
    expect(highlighted[1]?.spans).toEqual(plain[1]?.spans);
    expect(highlighted[3]?.spans).toEqual(plain[3]?.spans);
    expect(highlighted[4]?.spans).toEqual(plain[4]?.spans);

    const tokenClasses = highlighted[0]?.spans
      .map((span) => span.tokenClass)
      .filter((cls) => cls !== undefined);
    expect(tokenClasses).toContain("iris-tok-kw");

    const renderedBlock = CodeBlockChrome({
      language: "ts",
      lines: highlighted,
      copied: false,
      wrapped: false,
      onToggleWrap: noop,
      onCopy: noop,
    });
    const codeEl = collectElements(renderedBlock).find(
      (el) => el.type === "code",
    );
    expect(extractPlainText(codeEl)).toBe(`${sample}\n`);
  });
});

describe("fenced single-line bare code blocks", () => {
  it("renders bare single-line fenced blocks as CodeBlockView with pre, sticky header, and Copy button", () => {
    const tree = ReactMarkdown({
      children: "```\nbun install\n```\n\nRun `bun test` inline.",
      remarkPlugins: MARKDOWN_REMARK_PLUGINS,
      rehypePlugins: MARKDOWN_REHYPE_PLUGINS,
      components: MARKDOWN_COMPONENTS,
      urlTransform: sanitizeMarkdownUrl,
      skipHtml: true,
      disallowedElements: ["img"],
    });
    const expanded = expandMarkdownTree(tree, MARKDOWN_COMPONENTS);
    const elements = collectElements(expanded);

    const codeBlockNode = elements.find(
      (el) => typeof el.type === "function" && el.type.name === "CodeBlockView",
    );
    expect(codeBlockNode).toBeDefined();
    expect(codeBlockNode?.props["code"]).toBe("bun install");
    expect(codeBlockNode?.props["language"]).toBeUndefined();

    const inlineCodes = elements.filter(
      (el) =>
        el.type === "code" && el.props["className"] === "iris-inline-code",
    );
    expect(inlineCodes).toHaveLength(1);
    expect(extractPlainText(inlineCodes[0])).toBe("bun test");

    const chrome = CodeBlockChrome({
      language: undefined,
      lines: plainCodeLines("bun install"),
      copied: false,
      wrapped: false,
      onToggleWrap: noop,
      onCopy: noop,
    });
    const chromeEls = collectElements(chrome);
    expect(
      chromeEls.some((el) => el.props["className"] === "iris-code-block"),
    ).toBe(true);
    expect(
      chromeEls.some((el) => el.props["className"] === "iris-code-head-sticky"),
    ).toBe(true);
    expect(
      chromeEls.some(
        (el) => el.type === "pre" && el.props["className"] === "iris-code-pre",
      ),
    ).toBe(true);
    const copyBtn = chromeEls.find(
      (el) => el.type === "button" && el.props["aria-label"] === "Copy code",
    );
    expect(copyBtn).toBeDefined();
    expect(copyBtn?.props["data-iris-tooltip"]).toBe("Copy code");
    expect(copyBtn?.props["title"]).toBeUndefined();
    expect(extractPlainText(copyBtn)).toBe("Copy");
  });
});

describe("citation link hovercard and dangling parenthesis cleanup", () => {
  it("renders CitationLinkView without title attribute, with popover=hint, interestfor, and CSS-owned card typography", () => {
    const entry = {
      href: "https://www.example.com/budget",
      domain: "example.com",
      title: "Budget Overview Guide",
    };
    const rendered = CitationLinkView({
      safeHref: entry.href,
      entry,
      children: "example.com",
      popoverId: "iris-cite-test",
      anchorToken: "--iris-cite-test",
      hasPopover: true,
      useFallbackTimers: false,
    });
    const els = collectElements(rendered);
    const anchor = els.find((el) => el.type === "a");
    expect(anchor).toBeDefined();
    expect(anchor?.props["className"]).toBe("iris-cite-chip");
    expect(anchor?.props["title"]).toBeUndefined();
    expect(anchor?.props["interestfor"]).toBe("iris-cite-test");
    expect(anchor?.props["aria-describedby"]).toBe("iris-cite-test");

    const card = els.find(
      (el) => el.type === "span" && el.props["id"] === "iris-cite-test",
    );
    expect(card).toBeDefined();
    expect(card?.props["popover"]).toBe("hint");
    expect(card?.props["role"]).toBe("tooltip");

    for (const cls of [
      "iris-cite-card-domain",
      "iris-cite-card-title",
      "iris-cite-card-path",
    ]) {
      const part = els.find((el) => el.props["className"] === cls);
      expect(part).toBeDefined();
      expect(part?.props["style"]).toBeUndefined();
    }
  });

  it("strips bare parentheses wrapping inline citations while preserving substantive parentheticals and non-citations", () => {
    const citationMap = buildCitationMap([
      {
        type: "source_url",
        partId: "s1",
        url: "https://www.example.com/budget",
        title: "Budget Overview Guide",
      },
    ]);
    const components = createMarkdownComponents(citationMap);

    const renderWithCitations = (md: string) => {
      const tree = ReactMarkdown({
        children: md,
        remarkPlugins: MARKDOWN_REMARK_PLUGINS,
        rehypePlugins: MARKDOWN_REHYPE_PLUGINS,
        components,
        urlTransform: sanitizeMarkdownUrl,
        skipHtml: true,
        disallowedElements: ["img"],
      });
      return expandMarkdownTree(tree, components);
    };

    const strippedSpaced = renderWithCitations(
      "Verify budget totals before finalizing. ( [example.com](https://www.example.com/budget) )",
    );
    expect(extractPlainText(strippedSpaced)).toBe(
      "Verify budget totals before finalizing. example.com",
    );
    expect(
      collectElements(strippedSpaced).some((el) => el.type === CitationLink),
    ).toBe(true);

    const strippedTight = renderWithCitations(
      "Verify budget totals ([example.com](https://www.example.com/budget)).",
    );
    expect(extractPlainText(strippedTight)).toBe(
      "Verify budget totals example.com.",
    );

    const strippedListItem = renderWithCitations(
      "- Review items ([example.com](https://www.example.com/budget))",
    );
    expect(extractPlainText(strippedListItem).trim()).toBe(
      "Review items example.com",
    );

    const keptProseParens = renderWithCitations(
      "Verify (see [example.com](https://www.example.com/budget) for details).",
    );
    expect(extractPlainText(keptProseParens)).toBe(
      "Verify (see example.com for details).",
    );

    const keptNonCitation = renderWithCitations(
      "Read ([other.example](https://other.example/docs)).",
    );
    expect(extractPlainText(keptNonCitation)).toBe("Read (other.example).");
  });
});

function renderWithSoftBreaks(markdown: string) {
  const prepared = preprocessMathDelimiters(markdown);
  const tree = ReactMarkdown({
    children: prepared,
    remarkPlugins: MARKDOWN_REMARK_PLUGINS_WITH_BREAKS,
    rehypePlugins: MARKDOWN_REHYPE_PLUGINS,
    components: MARKDOWN_COMPONENTS,
    urlTransform: sanitizeMarkdownUrl,
    skipHtml: true,
    disallowedElements: ["img"],
  });
  return expandMarkdownTree(tree, MARKDOWN_COMPONENTS);
}

describe("SafeMarkdown preserveLineBreaks / remarkSoftBreaks", () => {
  it("renders single Shift+Enter newlines as <br> in paragraphs and inline phrasing without affecting default mode", () => {
    const withBreaks = renderWithSoftBreaks(
      "Line one\nLine two\n**Bold line**",
    );
    const htmlWithBreaks = serializeReactTree(withBreaks);
    expect(htmlWithBreaks).toContain("<br></br>");
    expect(
      collectElements(withBreaks).filter((el) => el.type === "br"),
    ).toHaveLength(2);
    expect(extractPlainText(withBreaks)).toBe("Line one\nLine two\nBold line");

    const defaultTree = ReactMarkdown({
      children: "Line one\nLine two",
      remarkPlugins: MARKDOWN_REMARK_PLUGINS,
      rehypePlugins: MARKDOWN_REHYPE_PLUGINS,
      urlTransform: sanitizeMarkdownUrl,
      skipHtml: true,
      disallowedElements: ["img"],
    });
    expect(
      collectElements(defaultTree).filter((el) => el.type === "br"),
    ).toHaveLength(0);
  });

  it("renders _italics_ while keeping intraword snake_case intact", () => {
    const rendered = renderWithSoftBreaks("Are you _sure_ about my_var_name?");
    const serialized = serializeReactTree(rendered);
    expect(serialized).toContain("<em>sure</em>");
    expect(serialized).toContain("my_var_name");
    expect(serialized).not.toContain("<em>var</em>");
  });

  it("leaves fenced code blocks, headings, lists, and tables untouched", () => {
    const fenced = renderWithSoftBreaks(
      "```ts\nconst a = 1;\nconst b = 2;\n```",
    );
    const els = collectElements(fenced);
    const codeBlock = els.find(
      (el) => typeof el.type === "function" && el.type.name === "CodeBlockView",
    );
    expect(codeBlock?.props["code"]).toBe("const a = 1;\nconst b = 2;");
    expect(els.filter((el) => el.type === "br")).toHaveLength(0);

    const listAndHeading = renderWithSoftBreaks("# Title\n\n- Alpha\n- Beta");
    const listEls = collectElements(listAndHeading);
    expect(listEls.some((el) => el.type === "h1")).toBe(true);
    expect(listEls.filter((el) => el.type === "li")).toHaveLength(2);
    expect(listEls.filter((el) => el.type === "br")).toHaveLength(0);
  });

  it.each([
    [
      "Meet <Entity>Example Cafe</Entity> today",
      "Meet <Entity>Example Cafe</Entity> today",
    ],
    ["<Card>\nBlock words stay\n</Card>", "Block words stay"],
    ["H<sub>2</sub>O and <b>bold</b>", "H2O and bold"],
    ["<div>\nInside a div\n</div>", "Inside a div"],
  ])("keeps the words in HTML: %s", (markdown, expected) => {
    const text = serializeReactTree(renderWithSoftBreaks(markdown));
    expect(text).toContain(expected);
  });

  it("autolinks bare URLs and strips raw HTML safely", () => {
    const rendered = renderWithSoftBreaks(
      "Check https://example.com/docs and <script>alert(1)</script> <b>tag</b>",
    );
    const els = collectElements(rendered);
    const anchor = els.find((el) => el.type === "a");
    expect(anchor?.props["href"]).toBe("https://example.com/docs");
    expect(els.some((el) => el.type === "script")).toBe(false);
    expect(els.some((el) => el.type === "b")).toBe(false);
  });
});
