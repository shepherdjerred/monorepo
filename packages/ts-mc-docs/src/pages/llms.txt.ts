import type { APIContext } from "astro";
import { collectStormDocs, groupStormDocsBySection } from "#src/storm-llms.ts";

export async function GET(context: APIContext): Promise<Response> {
  if (context.site === undefined) {
    throw new Error("Missing site URL in ts-mc-docs astro.config.ts");
  }
  const origin = context.site.origin;
  const groups = groupStormDocsBySection(await collectStormDocs(origin));

  const output: string[] = [
    "# The Storm — Player Documentation",
    "",
    "> Documentation for The Storm Minecraft server (Java + Bedrock, ts-mc.net).",
    "",
    `Complete markdown corpus: ${origin}/llms-full.txt`,
    "",
  ];

  for (const group of groups) {
    output.push(`## ${group.heading}`, "");
    for (const item of group.items) {
      const blurb = item.description.length > 0 ? ` — ${item.description}` : "";
      output.push(
        `- [${item.title}](${item.htmlUrl}) ([raw](${item.markdownUrl}))${blurb}`,
      );
    }
    output.push("");
  }

  return new Response(output.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
