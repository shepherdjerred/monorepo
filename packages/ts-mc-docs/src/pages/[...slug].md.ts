import type { APIContext, GetStaticPathsResult } from "astro";
import {
  collectStormDocs,
  serializeStormDoc,
  type StormDocRecord,
} from "#src/storm-llms.ts";

const SITE_ORIGIN = "https://docs.ts-mc.net";

type MirrorProps = {
  record: StormDocRecord;
};

export async function getStaticPaths(): Promise<GetStaticPathsResult> {
  const records = await collectStormDocs(SITE_ORIGIN);
  return records.map((record) => ({
    params: { slug: record.slug },
    props: { record },
  }));
}

export function GET(context: APIContext<MirrorProps>): Response {
  return new Response(serializeStormDoc(context.props.record), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
}
