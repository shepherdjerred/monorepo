import { formatMicrosUsd } from "@shepherdjerred/ops-clients/pinterest/budget.ts";
import type {
  PinterestAudience,
  PinterestConversionTag,
  PinterestKeyword,
  PinterestPageVisitEvent,
} from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import { formatCell, formatTable } from "./format.ts";

export function formatAudiencesMarkdown(
  audiences: readonly PinterestAudience[],
): string {
  const lines = ["## Pinterest Audiences", ""];
  if (audiences.length === 0) {
    lines.push("No audiences found.");
    return lines.join("\n");
  }
  lines.push(
    formatTable(
      ["ID", "Name", "Type", "Size", "Status"],
      audiences.map((a) => [
        formatCell(a.id),
        formatCell(a.name),
        formatCell(a.audience_type),
        formatCell(a.size),
        formatCell(a.status),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatTagsMarkdown(
  tags: readonly PinterestConversionTag[],
  pageVisits: readonly PinterestPageVisitEvent[],
): string {
  const lines = ["## Pinterest Conversion Tags", ""];
  if (tags.length === 0) {
    lines.push("No conversion tags found.");
  } else {
    lines.push(
      formatTable(
        ["ID", "Name", "Status", "Enhanced Match", "Last Fired"],
        tags.map((t) => [
          formatCell(t.id),
          formatCell(t.name),
          formatCell(t.status),
          formatCell(t.enhanced_match_status),
          t.last_fired_time_ms === null || t.last_fired_time_ms === undefined
            ? "—"
            : new Date(t.last_fired_time_ms).toISOString(),
        ]),
      ),
    );
  }
  lines.push(
    "",
    `Recent page_visit events observed: ${String(pageVisits.length)}`,
  );
  return lines.join("\n");
}

export function formatKeywordsMarkdown(
  keywords: readonly PinterestKeyword[],
): string {
  const lines = ["## Pinterest Keywords", ""];
  if (keywords.length === 0) {
    lines.push("No keywords found.");
    return lines.join("\n");
  }
  lines.push(
    formatTable(
      ["ID", "Value", "Match", "Bid", "Parent", "Archived"],
      keywords.map((k) => [
        formatCell(k.id),
        formatCell(k.value),
        formatCell(k.match_type),
        formatMicrosUsd(k.bid),
        formatCell(k.parent_id),
        String(k.archived ?? false),
      ]),
    ),
  );
  return lines.join("\n");
}
