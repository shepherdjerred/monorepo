import type { FilePart } from "@shepherdjerred/iris-protocol/messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { AttachmentView } from "#src/features/chat/attachments/attachment-view.tsx";
import {
  classifyInlineDocument,
  DocumentTextBody,
  formatDocumentText,
  isInlineDocumentAttachment,
  WorkbenchDocumentView,
} from "#src/features/workbench/workbench-document-view.tsx";

function makeFilePart(overrides: Partial<FilePart> = {}): FilePart {
  return {
    type: "file",
    partId: "file-1",
    blobRef: "attachments/abc123-report.md",
    name: "report.md",
    mediaType: "text/markdown",
    sizeBytes: 4096,
    ...overrides,
  };
}

describe("isInlineDocumentAttachment & classifyInlineDocument", () => {
  test("matches markdown, pdf, json, csv, plain text, and code files", () => {
    const supported: readonly (readonly [string, string, string])[] = [
      ["text/markdown", "report.md", "markdown"],
      ["text/markdown; charset=utf-8", "notes", "markdown"],
      ["application/octet-stream", "GUIDE.MARKDOWN", "markdown"],
      ["text/plain", "summary.md", "markdown"],
      ["application/pdf", "paper.pdf", "pdf"],
      ["application/octet-stream", "brief.PDF", "pdf"],
      ["application/json", "config.json", "json"],
      ["text/plain", "payload.json", "json"],
      ["text/csv", "metrics.csv", "csv"],
      ["text/plain", "notes.txt", "text"],
      ["application/octet-stream", "table.tsv", "csv"],
      ["application/octet-stream", "architecture.mmd", "mermaid"],
      ["application/geo+json", "route.geojson", "geojson"],
      ["application/octet-stream", "changes.diff", "text"],
      ["application/octet-stream", "deploy.yaml", "text"],
      ["application/octet-stream", "deploy.yml", "text"],
      ["application/octet-stream", "Cargo.toml", "text"],
      ["application/octet-stream", "feed.xml", "text"],
      ["application/octet-stream", "query.sql", "text"],
      ["application/octet-stream", "index.ts", "text"],
      ["application/octet-stream", "app.tsx", "text"],
      ["application/octet-stream", "main.js", "text"],
      ["application/octet-stream", "script.py", "text"],
      ["application/octet-stream", "run.sh", "text"],
      ["application/octet-stream", "theme.css", "text"],
    ];

    for (const [mediaType, name, expectedKind] of supported) {
      expect(isInlineDocumentAttachment(mediaType, name)).toBe(true);
      expect(classifyInlineDocument(mediaType, name)).toBe(expectedKind);
    }
  });

  test("rejects archives, images, media, html, and unknown binaries", () => {
    const unsupported: readonly (readonly [string, string])[] = [
      ["application/zip", "bundle.zip"],
      ["image/png", "screenshot.png"],
      ["image/jpeg", "photo.jpg"],
      ["video/mp4", "demo.mp4"],
      ["audio/mpeg", "clip.mp3"],
      ["text/html", "visualizer.html"],
      ["application/octet-stream", "firmware.bin"],
    ];

    for (const [mediaType, name] of unsupported) {
      expect(isInlineDocumentAttachment(mediaType, name)).toBe(false);
      expect(classifyInlineDocument(mediaType, name)).toBeNull();
    }
  });
});

describe("formatDocumentText", () => {
  test("pretty-prints valid small JSON and preserves invalid, truncated, or non-JSON text", () => {
    expect(formatDocumentText('{"a":1,"b":[2,3]}', "json", false)).toBe(
      '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}',
    );
    expect(formatDocumentText("{bad json", "json", false)).toBe("{bad json");
    expect(formatDocumentText('{"a":1}', "json", true)).toBe('{"a":1}');
    expect(formatDocumentText("# Heading\n\nBody", "markdown", false)).toBe(
      "# Heading\n\nBody",
    );
  });
});

describe("AttachmentView inline document rendering (SSR)", () => {
  test("renders Open button and Workbench trigger for text/markdown instead of download-only", () => {
    const html = renderToStaticMarkup(
      createElement(AttachmentView, {
        sessionId: "sess-1",
        part: makeFilePart({
          name: "research-report.md",
          mediaType: "text/markdown",
          caption: "Q4 Research Report",
        }),
      }),
    );

    expect(html).toContain('aria-label="Open research-report.md"');
    expect(html).toContain('aria-label="Open Q4 Research Report in Workbench"');
    expect(html).toContain("> Open</button>");
    expect(html).toContain('download="research-report.md"');
    expect(html).toContain('aria-label="Download research-report.md"');
    expect(html).not.toContain('target="_blank"');
  });

  test("renders button tile for user-tile markdown attachments instead of download link", () => {
    const html = renderToStaticMarkup(
      createElement(AttachmentView, {
        sessionId: "sess-1",
        variant: "user-tile",
        part: makeFilePart({
          name: "notes.md",
          mediaType: "text/markdown",
        }),
      }),
    );

    expect(html).toContain("<button");
    expect(html).toContain('class="iris-user-doc-tile"');
    expect(html).toContain('aria-label="Open notes.md (MD, 4.0 KB)"');
    expect(html).not.toContain('download="notes.md"');
  });

  test("keeps binary archives download-only without an Open button", () => {
    const html = renderToStaticMarkup(
      createElement(AttachmentView, {
        sessionId: "sess-1",
        part: makeFilePart({
          name: "archive.zip",
          mediaType: "application/zip",
          blobRef: "attachments/abc123-archive.zip",
        }),
      }),
    );

    expect(html).toContain('download="archive.zip"');
    expect(html).toContain("Download");
    expect(html).not.toContain("Open archive.zip");
  });
});

describe("WorkbenchDocumentView rendering (SSR)", () => {
  test("renders PDF attachments inside an inline PDF object with Open in tab and Download actions", () => {
    const html = renderToStaticMarkup(
      createElement(WorkbenchDocumentView, {
        sessionId: "sess-1",
        title: "Architecture Brief",
        part: makeFilePart({
          name: "brief.pdf",
          mediaType: "application/pdf",
          blobRef: "attachments/abc123-brief.pdf",
        }),
      }),
    );

    expect(html).toContain("<object");
    expect(html).toContain('type="application/pdf"');
    expect(html).toContain('class="iris-wb-iframe"');
    expect(html).toContain('aria-label="Architecture Brief"');
    expect(html).toContain(
      'data="/api/attachments/sess-1/abc123-brief.pdf?name=brief.pdf"',
    );
    expect(html).toContain("Open in tab");
    expect(html).toContain("Download");
  });

  test("renders Markdown documents with Rendered/Raw tabs, SafeMarkdown output, Copy, and Download", () => {
    const html = renderToStaticMarkup(
      createElement(DocumentTextBody, {
        sessionId: "sess-1",
        part: makeFilePart({
          name: "report.md",
          mediaType: "text/markdown",
        }),
        docKind: "markdown",
        content:
          "# Executive Summary\n\nSee **primary** [source](https://example.com).",
        truncated: false,
        staleNotice: false,
        downloadUrl: "/api/attachments/sess-1/abc123-report.md?download=1",
      }),
    );

    expect(html).toContain("Rendered");
    expect(html).toContain("Raw");
    expect(html).toContain("Copy");
    expect(html).toContain("Download");
    expect(html).toContain("<h1>Executive Summary</h1>");
    expect(html).toContain("<strong>primary</strong>");
    expect(html).toContain('href="https://example.com"');
  });

  test("renders JSON documents pretty-printed inside iris-tool-pre without Markdown tabs", () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(DocumentTextBody, {
          sessionId: "sess-1",
          part: makeFilePart({
            name: "metrics.json",
            mediaType: "application/json",
            blobRef: "attachments/abc123-metrics.json",
          }),
          docKind: "json",
          content: '{"ok":true,"count":3}',
          truncated: false,
          staleNotice: false,
          downloadUrl: "/api/attachments/sess-1/abc123-metrics.json?download=1",
        }),
      ),
    );

    expect(html).toContain('class="iris-tool-pre iris-scratch-pre"');
    expect(html).toContain("&quot;ok&quot;: true");
    expect(html).not.toContain("Rendered");
    expect(html).toContain("Copy");
    expect(html).toContain("Download");
  });
});
