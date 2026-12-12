import { getEntry } from "astro:content";

export async function loadFieldGuides() {
  const source = await getEntry("fieldGuides", "field-guides");
  if (source === undefined) {
    throw new Error("Missing Essentials resource guides/field-guides.yml");
  }
  return source.data.topics;
}

const FIELD_GUIDES = "<FieldGuides />";

/** Includes the generated guide text and links in the Markdown mirrors. */
export function expandFieldGuides(
  body: string,
  topics: Awaited<ReturnType<typeof loadFieldGuides>>,
): string {
  return body.replace(FIELD_GUIDES, () =>
    topics
      .map((topic) => {
        const links = topic.links.map(
          ({ label, path }) => `- [${markdownText(label)}](${path})`,
        );
        return [
          `## ${markdownText(topic.title)}`,
          ...topic.pages.map(markdownText),
          links.join("\n"),
        ].join("\n\n");
      })
      .join("\n\n"),
  );
}

function markdownText(text: string): string {
  return text.replace(/[\\`*_{}\[\]<>]/gu, "\\$&");
}
