import { selectAll, selectOne } from "#integrations/html-select.ts";
import { DomUtils, parseDocument } from "htmlparser2";
import {
  IntegrationError,
  request,
  type FetchTransport,
} from "#integrations/http.ts";
import { boundedBytes } from "#integrations/providers.ts";
import type { SubtitleScoreReferenceV1 } from "#shared/subtitle-maintenance/score.ts";
import { normalizeMediaTitle } from "#domain/release-name/title.ts";

const BASE = "https://subf2m.co";
const ORDINALS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
  "eleventh",
  "twelfth",
  "thirteenth",
  "fourteenth",
  "fifteenth",
  "sixteenth",
  "seventeenth",
  "eighteenth",
  "nineteenth",
  "twentieth",
];

function allowedPath(value: string): URL {
  const url = new URL(value, BASE);
  if (
    url.origin !== BASE ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    !/^\/(?:subtitles|subtitle|download)\/[\w/-]+$/iu.test(url.pathname) ||
    url.search !== ""
  )
    throw new IntegrationError("subf2m", "invalid-response");
  return url;
}

function titleMatches(value: string, reference: SubtitleScoreReferenceV1) {
  const year = /\s*\((\d{4})\)\s*$/u.exec(value);
  const title = value.replace(/(?:\s*\(\d{4}\))+\s*$/u, "").trim();
  if (
    year !== null &&
    reference.year !== null &&
    Number(year[1]) !== reference.year
  )
    return false;
  if (reference.kind === "movie")
    return (
      reference.year !== null &&
      year !== null &&
      normalizeMediaTitle(title) === normalizeMediaTitle(reference.title)
    );
  const season =
    /^(.*\S)\s[-–(]\s*([a-z]+|\d+)\s+(?:season|series)\)?$/iu.exec(title) ??
    /^(.*\S)\s[-–(]\s*(?:season|series)\s+([a-z]+|\d+)\)?$/iu.exec(title);
  if (season?.[1] === undefined || season[2] === undefined) return false;
  const number = /^\d+$/u.test(season[2])
    ? Number(season[2])
    : ORDINALS.indexOf(season[2].toLowerCase()) + 1;
  return (
    number > 0 &&
    number === reference.season &&
    normalizeMediaTitle(season[1]) === normalizeMediaTitle(reference.title)
  );
}

/** Fixed-origin bounded native HTML contract used by Bazarr's observed fallback.
 * Challenge pages stay an explicit interaction requirement. */
export class Subf2mProvider {
  constructor(private readonly transport: FetchTransport = fetch) {}
  private async read(url: URL, signal?: AbortSignal) {
    try {
      return await request(this.transport, "subf2m", url, {
        method: "GET",
        mutation: false,
        headers: {
          "User-Agent": "Media subtitle maintenance",
          Accept: "text/html,application/zip",
        },
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (error instanceof IntegrationError && error.status === 403)
        throw new IntegrationError("subf2m", "interaction-required", 403);
      throw error;
    }
  }
  private async html(url: URL, signal?: AbortSignal) {
    const response = await this.read(url, signal);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await boundedBytes(response, 2 * 1024 * 1024, "subf2m"),
    );
    if (/cf-chl-|challenge-platform|just a moment/iu.test(text))
      throw new IntegrationError("subf2m", "interaction-required");
    return parseDocument(text);
  }
  async search(reference: SubtitleScoreReferenceV1, signal?: AbortSignal) {
    const url = new URL("/subtitles/searchbytitle", BASE);
    url.search = new URLSearchParams({
      query: reference.title,
      l: "",
    }).toString();
    const page = await this.html(url, signal);
    const paths = selectAll("li div.title a", page)
      .filter((node) =>
        titleMatches(DomUtils.textContent(node).trim(), reference),
      )
      .slice(0, 3)
      .map((node) => allowedPath(node.attribs["href"] ?? "").pathname);
    const candidates: { page: string; release: string; description: string }[] =
      [];
    for (const path of new Set(paths)) {
      const document = await this.html(allowedPath(`${path}/english`), signal);
      const imdb = selectOne(
        ".header h2 a[href*='imdb.com/title/']",
        document,
      )?.attribs["href"]?.match(/\/(tt\d+)(?:\/|$)/u)?.[1];
      if (
        imdb !== undefined &&
        reference.imdbId !== null &&
        imdb !== reference.imdbId
      )
        continue;
      for (const item of selectAll("li.item", document).slice(0, 100)) {
        const href = selectOne("a.download.icon-download", item)?.attribs[
          "href"
        ];
        if (href === undefined) continue;
        const destination = allowedPath(href).pathname;
        const description = DomUtils.textContent(
          selectAll(".comment-col p", item),
        ).trim();
        for (const release of selectAll("ul.scrolllist li", item)
          .map((node) => DomUtils.textContent(node).trim())
          .filter((value) => value.length > 0))
          candidates.push({ page: destination, release, description });
      }
    }
    return candidates.slice(0, 100);
  }
  async download(
    page: string,
    beforeDownload: () => Promise<void>,
    signal?: AbortSignal,
  ) {
    const detail = allowedPath(page);
    // Only the English detail page can be fetched before the quota claim.
    if (!/^\/subtitles\/[\w-]+\/english\/\d+$/u.test(detail.pathname))
      throw new IntegrationError("subf2m", "invalid-response");
    const document = await this.html(detail, signal);
    const href = selectOne("a#downloadButton", document)?.attribs["href"];
    if (href === undefined)
      throw new IntegrationError("subf2m", "invalid-response");
    const archive = allowedPath(href);
    signal?.throwIfAborted();
    await beforeDownload();
    return boundedBytes(
      await this.read(archive, signal),
      8 * 1024 * 1024,
      "subf2m",
    );
  }
}
