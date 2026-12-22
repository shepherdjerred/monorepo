import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  TIPS_CONTENT_ROOT,
  type ChampionTipsFetcher,
} from "#src/tips/output/client.ts";

const GENERATED = path.resolve(import.meta.dirname, "../generated");

/**
 * A fetcher that answers the content root from the committed generated files,
 * the way the site origin serves them: a champion with no file is a 404.
 * For tests of pages that load tips.
 */
export const diskTipsFetcher: ChampionTipsFetcher = async (url) => {
  const prefix = `${TIPS_CONTENT_ROOT}/`;
  if (!url.startsWith(prefix)) {
    return new Response("Not found", { status: 404 });
  }
  const file = path.resolve(
    GENERATED,
    decodeURIComponent(url.slice(prefix.length)),
  );
  if (!file.startsWith(`${GENERATED}${path.sep}`)) {
    return new Response("Not found", { status: 404 });
  }
  try {
    return new Response(await readFile(file), {
      headers: { "content-type": "application/json" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
};
