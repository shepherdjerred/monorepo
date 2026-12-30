import { QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  formatExternalSourceLabel,
  ImportedSourceBadge,
} from "#src/features/import/import-badge.tsx";
import {
  formatFileSize,
  formatImportSummaryHeadline,
  ImportSummarySchema,
  isSupportedImportFile,
  type ImportSummary,
} from "#src/features/import/import-client.ts";
import { ImportSummaryBanner } from "#src/features/import/import-parts.tsx";
import { SettingsImportSection } from "#src/features/import/settings-import-section.tsx";
import {
  createIrisQueryClient,
  createIrisTRPCClient,
  TRPCProvider,
} from "#src/sync/trpc.ts";

function renderSettingsImportSection(): string {
  const queryClient = createIrisQueryClient();
  const trpcClient = createIrisTRPCClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TRPCProvider, {
        trpcClient,
        queryClient,
        children: createElement(SettingsImportSection),
      }),
    ),
  );
}

describe("ImportedSourceBadge & formatExternalSourceLabel", () => {
  test("formats labels for ChatGPT, Claude, and Gemini", () => {
    expect(formatExternalSourceLabel("chatgpt")).toBe("ChatGPT");
    expect(formatExternalSourceLabel("claude")).toBe("Claude");
    expect(formatExternalSourceLabel("gemini")).toBe("Gemini");
  });

  test("renders subtle source pill for each supported provider and omits when undefined", () => {
    expect(
      renderToStaticMarkup(
        createElement(ImportedSourceBadge, { source: undefined }),
      ),
    ).toBe("");

    for (const [source, label] of [
      ["chatgpt", "ChatGPT"],
      ["claude", "Claude"],
      ["gemini", "Gemini"],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(ImportedSourceBadge, { source }),
      );
      expect(html).toContain("iris-import-source-badge");
      expect(html).toContain(`data-source="${source}"`);
      expect(html).toContain(`title="Imported from ${label}"`);
      expect(html).toContain(`Imported from </span>${label}`);
    }
  });
});

describe("SettingsImportSection form markup", () => {
  test("renders accessible file dropzone, format select, archive state select, actions, and CLI hint", () => {
    const html = renderSettingsImportSection();

    expect(html).toContain('action="/api/import"');
    expect(html).toContain('method="post"');
    expect(html.toLowerCase()).toContain('enctype="multipart/form-data"');
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".zip,.json,.html"');
    expect(html).toContain('name="file"');
    expect(html).toContain('data-drag-active="false"');

    // Explicit <label for="..."> associations for file input and both selects
    const labelForMatches = [...html.matchAll(/<label[^>]+for="([^"]+)"/gu)];
    expect(labelForMatches.length).toBeGreaterThanOrEqual(3);
    for (const match of labelForMatches) {
      const id = match[1];
      expect(id).toBeDefined();
      expect(html).toContain(`id="${id ?? ""}"`);
    }

    // Format selector options
    expect(html).toContain('name="format"');
    expect(html).toContain("Auto-detect");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("Claude");
    expect(html).toContain("Gemini");

    // Archive state selector defaults to preserve
    expect(html).toContain('name="archived"');
    expect(html).toContain(
      "Preserve source archive state (archived stays archived, active stays normal)",
    );
    expect(html).toContain("Archive all imported chats");
    expect(html).toContain("Keep all imported chats active");
    expect(html).toMatch(/<option[^>]*value="preserve"[^>]*selected=""/u);

    // Action buttons start disabled until a file is chosen
    expect(html).toContain("Preview (Dry Run)");
    expect(html).toContain("Import Chats");
    expect(html).toMatch(
      /<button[^>]*type="button"[^>]*disabled=""[^>]*>.*Preview \(Dry Run\)/u,
    );
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*disabled=""[^>]*>.*Import Chats/u,
    );

    // CLI helper note for very large exports
    expect(html).toContain("iris-import &lt;archive.zip&gt;");
  });
});

describe("ImportSummaryBanner & ImportSummarySchema", () => {
  test("parses valid import summaries and rejects malformed shapes", () => {
    const valid = ImportSummarySchema.parse({
      format: "chatgpt",
      totalParsed: 18,
      importedCount: 12,
      skippedDuplicates: 4,
      emptySkipped: 2,
      totalMessages: 340,
      dryRun: true,
      errors: ["Skipped malformed node in chat #7"],
    });
    expect(valid.format).toBe("chatgpt");
    expect(valid.importedCount).toBe(12);
    expect(valid.errors).toEqual(["Skipped malformed node in chat #7"]);

    expect(
      ImportSummarySchema.safeParse({
        format: "unknown-provider",
        totalParsed: 1,
        importedCount: 1,
        skippedDuplicates: 0,
        emptySkipped: 0,
        totalMessages: 2,
        dryRun: false,
        errors: [],
      }).success,
    ).toBe(false);

    expect(
      ImportSummarySchema.safeParse({
        format: "claude",
        totalParsed: -1,
        importedCount: 0,
        skippedDuplicates: 0,
        emptySkipped: 0,
        totalMessages: 0,
        dryRun: false,
        errors: [],
      }).success,
    ).toBe(false);

    expect(
      ImportSummarySchema.safeParse({
        format: "gemini",
        totalParsed: 5,
      }).success,
    ).toBe(false);
  });

  test("renders dry-run preview summary, actual import summary, and alert errors", () => {
    const dryRunSummary: ImportSummary = {
      format: "chatgpt",
      totalParsed: 15,
      importedCount: 12,
      skippedDuplicates: 3,
      emptySkipped: 0,
      totalMessages: 340,
      dryRun: true,
      errors: [],
    };
    expect(formatImportSummaryHeadline(dryRunSummary)).toBe(
      "Preview: 12 chats ready to import (340 messages) · 3 duplicates skipped",
    );

    const dryHtml = renderToStaticMarkup(
      createElement(ImportSummaryBanner, { summary: dryRunSummary }),
    );
    expect(dryHtml).toContain('role="status"');
    expect(dryHtml).toContain('data-dry-run="true"');
    expect(dryHtml).toContain("Source: ChatGPT");
    expect(dryHtml).toContain(
      "Preview: 12 chats ready to import (340 messages) · 3 duplicates skipped",
    );
    expect(dryHtml).not.toContain('role="alert"');

    const importedSummary: ImportSummary = {
      format: "claude",
      totalParsed: 7,
      importedCount: 4,
      skippedDuplicates: 1,
      emptySkipped: 2,
      totalMessages: 92,
      dryRun: false,
      errors: ["Conversation #5 missing timestamps"],
    };
    expect(formatImportSummaryHeadline(importedSummary)).toBe(
      "Imported 4 chats (92 messages) · 1 duplicate skipped",
    );

    const importedHtml = renderToStaticMarkup(
      createElement(ImportSummaryBanner, { summary: importedSummary }),
    );
    expect(importedHtml).toContain('data-dry-run="false"');
    expect(importedHtml).toContain("Source: Claude");
    expect(importedHtml).toContain("Empty skipped: 2");
    expect(importedHtml).toContain('role="alert"');
    expect(importedHtml).toContain("Conversation #5 missing timestamps");
  });
});

describe("formatFileSize & isSupportedImportFile", () => {
  test("formats byte sizes cleanly across B, KB, MB, and GB", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(-12)).toBe("0 B");
    expect(formatFileSize(Number.NaN)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(4_404_019)).toBe("4.2 MB");
    expect(formatFileSize(1_610_612_736)).toBe("1.50 GB");
  });

  test("accepts .zip, .json, and .html exports case-insensitively", () => {
    expect(isSupportedImportFile({ name: "chatgpt-export.zip" })).toBe(true);
    expect(isSupportedImportFile({ name: "conversations.JSON" })).toBe(true);
    expect(isSupportedImportFile({ name: "MyActivity.html" })).toBe(true);
    expect(isSupportedImportFile({ name: "screenshot.png" })).toBe(false);
    expect(isSupportedImportFile({ name: "notes.txt" })).toBe(false);
  });
});
