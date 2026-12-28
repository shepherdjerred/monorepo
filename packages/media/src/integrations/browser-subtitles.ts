import { setTimeout as delay } from "node:timers/promises";
import { load } from "cheerio";
import { z } from "zod";
import {
  endpoint,
  IntegrationError,
  json,
  request,
  type FetchTransport,
} from "./http.ts";
import { boundedBytes } from "./providers.ts";
import { sameOriginUrl } from "./provider-urls.ts";
import { isMachineLabelled } from "./subtitle-validation.ts";
import { allowedSubtitleUrl } from "./subtitle-providers.ts";
import {
  parseOpenedSubtitleTabId,
  startSubtitleBrowserProfile,
  type SubtitleBrowserCredential,
} from "./subtitle-browser-profile.ts";

export type SubtitlePageCandidate = {
  id: string;
  release: string;
  pageUrl: string;
  provenance: "official" | "original" | "other" | "unknown";
  simplifiedLabel: boolean;
};

const signalInit = (signal?: AbortSignal): RequestInit =>
  signal === undefined ? {} : { signal };

export class SubhdProvider {
  constructor(private readonly transport: FetchTransport = fetch) {}

  async search(
    query: string,
    signal?: AbortSignal,
  ): Promise<SubtitlePageCandidate[]> {
    z.string().trim().min(1).max(200).parse(query);
    const url = endpoint(
      "https://subhd.tv",
      `search/${encodeURIComponent(query)}`,
    );
    const response = await request(
      this.transport,
      "subhd",
      url,
      signalInit(signal),
    );
    return parseSubhdSearch(
      new TextDecoder().decode(
        await boundedBytes(response, 2 * 1024 * 1024, "subhd"),
      ),
    );
  }

  async downloadAuthorized(
    url: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const approved = allowedSubtitleUrl(url, ["dl.subhd.me"]);
    const response = await request(
      this.transport,
      "subhd",
      approved,
      signalInit(signal),
    );
    return await boundedBytes(response, 32 * 1024 * 1024, "subhd");
  }
}

export function parseSubhdSearch(html: string): SubtitlePageCandidate[] {
  const doc = load(html);
  if (
    doc("#challenge-running,iframe[src*='challenges']").length > 0 ||
    /Just a moment/iu.test(doc("title").text())
  )
    throw new IntegrationError("subhd", "interaction-required");
  const results: SubtitlePageCandidate[] = [];
  for (const block of doc("div.bg-white")) {
    const card = doc(block);
    const href = card.find("a[href^='/a/']").first().attr("href");
    const id = href?.match(/^\/a\/([a-z\d]+)$/iu)?.[1];
    const release = card.find("div.view-text").text().trim();
    if (id === undefined || release === "") continue;
    const text = card.text();
    const labels = new Set(
      card
        .find("div.text-truncate span")
        .toArray()
        .map((span) => doc(span).text().trim()),
    );
    if (
      isMachineLabelled(text) ||
      !["简体", "簡體"].some((label) => labels.has(label)) ||
      !["SRT", "ASS", "SSA"].some((label) => labels.has(label))
    )
      continue;
    const provenance = subhdProvenance(text);
    if (provenance === "unknown") continue;
    results.push({
      id,
      release,
      pageUrl: `https://subhd.tv/a/${id}`,
      provenance,
      simplifiedLabel: true,
    });
  }
  if (
    results.length === 0 &&
    doc("div.bg-white").length === 0 &&
    !/没有|暂无|未找到/u.test(doc("body").text())
  )
    throw new IntegrationError("subhd", "invalid-response");
  return results;
}

function subhdProvenance(text: string): SubtitlePageCandidate["provenance"] {
  if (text.includes("官方字幕")) return "official";
  if (text.includes("原创翻译")) return "original";
  return text.includes("其他来源") ? "other" : "unknown";
}

/** Browser cookies and tickets remain within the dedicated browser profile. */
export class SubtitleBrowser {
  constructor(
    private readonly config: SubtitleBrowserCredential,
    private readonly transport: FetchTransport = fetch,
  ) {}

  async openSubhd(
    subtitleId: string,
    signal?: AbortSignal,
    beforeOpen?: () => Promise<void>,
  ): Promise<string> {
    z.string()
      .regex(/^[a-z\d]+$/iu)
      .parse(subtitleId);
    const sessionId = await startSubtitleBrowserProfile(
      this.config,
      this.transport,
      signal,
    );
    await beforeOpen?.();
    const url = `https://subhd.tv/a/${subtitleId}`;
    return parseOpenedSubtitleTabId(
      await this.post("v1/tabs/open", { sessionId, url }, signal),
    );
  }

  /** Call again after a durable wait if the page is still loading. Challenges require human interaction. */
  async prepareSubhd(
    tabId: string,
    subtitleId: string,
    signal?: AbortSignal,
  ): Promise<"loading" | "prepared"> {
    z.string()
      .regex(/^[a-z\d]+$/iu)
      .parse(subtitleId);
    const path = `/a/${subtitleId}`;
    const state = await this.pageState(tabId, path, signal);
    if (state === "loading") return state;
    const expression = `(async()=>{const response=await fetch('/api/sub/prepare-download',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'},body:JSON.stringify({sid:${JSON.stringify(subtitleId)}})});if(!response.ok)return {prepared:false};const result=await response.json();if(result.success!==true||typeof result.url!=='string')return {prepared:false};const target=new URL(result.url,location.origin);if(target.origin!==location.origin||target.pathname!==${JSON.stringify(`/down/${subtitleId}`)})return {prepared:false};setTimeout(()=>location.assign(target.href),100);return {prepared:true};})()`;
    const result = z
      .object({ prepared: z.boolean() })
      .parse(await this.evaluate(tabId, expression, signal));
    if (!result.prepared)
      throw new IntegrationError("subhd", "interaction-required");
    return "prepared";
  }

  /** The returned short-lived CDN URL stays Activity-local and must not enter workflow history. */
  async resolveSubhd(
    tabId: string,
    subtitleId: string,
    signal?: AbortSignal,
    beforeDownload?: () => Promise<void>,
  ): Promise<{ status: "loading" } | { status: "ready"; url: string }> {
    z.string()
      .regex(/^[a-z\d]+$/iu)
      .parse(subtitleId);
    if (
      (await this.pageState(tabId, `/down/${subtitleId}`, signal)) === "loading"
    )
      return { status: "loading" };
    await beforeDownload?.();
    const expression = `(async()=>{const response=await fetch('/api/sub/down',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sid:${JSON.stringify(subtitleId)}})});if(!response.ok)return {success:false};const result=await response.json();if(result.success!==true||typeof result.url!=='string')return {success:false};return {success:true,url:result.url};})()`;
    const result = z
      .object({ success: z.boolean(), url: z.string().optional() })
      .parse(await this.evaluate(tabId, expression, signal));
    if (!result.success || result.url === undefined)
      throw new IntegrationError("subhd", "interaction-required");
    return {
      status: "ready",
      url: allowedSubtitleUrl(result.url, ["dl.subhd.me"]).href,
    };
  }

  async close(tabId: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.post(`v1/tabs/${encodeURIComponent(tabId)}/close`, {}, signal);
    } catch (error) {
      if (!(error instanceof IntegrationError) || error.status !== 404)
        throw error;
    }
  }

  private async pageState(
    tabId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<"loading" | "ready"> {
    const expression =
      "({origin:location.origin,path:location.pathname,ready:document.readyState,challenge:!!document.querySelector('#challenge-running,iframe[src*=challenges]')||/Just a moment|下载页面已失效/.test(document.title)})";
    const state = z
      .object({
        origin: z.string(),
        path: z.string(),
        ready: z.string(),
        challenge: z.boolean(),
      })
      .parse(await this.evaluate(tabId, expression, signal));
    if (state.challenge)
      throw new IntegrationError("subhd", "interaction-required");
    if (state.origin !== "https://subhd.tv")
      throw new IntegrationError("subhd", "invalid-response");
    return state.path === path && state.ready === "complete"
      ? "ready"
      : "loading";
  }

  private async evaluate(
    tabId: string,
    expression: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const data = await this.post(
      `v1/tabs/${encodeURIComponent(tabId)}/evaluate`,
      { expression },
      signal,
    );
    return z.object({ result: z.unknown() }).parse(data).result;
  }

  private async post(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await request(
      this.transport,
      "subtitle-browser",
      endpoint(this.config.baseUrl, path),
      {
        method: "POST",
        mutation: true,
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    return await json(response, "subtitle-browser");
  }
}

const ZIMUKU_HOSTS = [
  "srtku.com",
  "www.srtku.com",
  "dl.srtku.com",
  "zimuku.org",
  "dl.zimuku.org",
] as const;
const defaultZimukuPaceMs = () => 2000 + Math.floor(Math.random() * 1001);

export class ZimukuProvider {
  private readonly baseUrl = "https://srtku.com";
  private lastRequestAtMs: number | null = null;
  constructor(
    private readonly transport: FetchTransport = fetch,
    private readonly paceMs: () => number = defaultZimukuPaceMs,
  ) {}

  async search(
    query: string,
    signal?: AbortSignal,
  ): Promise<{ title: string; pageUrl: string }[]> {
    z.string().trim().min(1).max(200).parse(query);
    const url = endpoint(this.baseUrl, "search");
    url.search = new URLSearchParams({ q: query }).toString();
    const doc = load(await this.html(url, signal));
    const results = doc("div.item p.tt.clearfix a")
      .toArray()
      .map((anchor) => {
        const href = doc(anchor).attr("href");
        if (href === undefined)
          throw new IntegrationError("zimuku", "invalid-response");
        return {
          title: doc(anchor).text().trim(),
          pageUrl: sameOriginUrl(href, this.baseUrl).href,
        };
      });
    if (results.length === 0 && !/没有|暂无|未找到/u.test(doc("body").text()))
      throw new IntegrationError("zimuku", "invalid-response");
    return results;
  }

  async candidates(
    pageUrl: string,
    signal?: AbortSignal,
  ): Promise<SubtitlePageCandidate[]> {
    const doc = load(
      await this.html(sameOriginUrl(pageUrl, this.baseUrl), signal),
    );
    if (doc("tbody").length === 0)
      throw new IntegrationError("zimuku", "invalid-response");
    return doc("tbody tr")
      .toArray()
      .flatMap((row): SubtitlePageCandidate[] => {
        const element = doc(row);
        if (isMachineLabelled(element.text())) return [];
        const link = element.find("a").first();
        const href = link.attr("href");
        if (href === undefined)
          throw new IntegrationError("zimuku", "invalid-response");
        const url = sameOriginUrl(href, this.baseUrl);
        const images = element.find("td.tac.lang img").toArray();
        const simplifiedLabel = images.some((image) => {
          const src = doc(image).attr("src") ?? "";
          return src.includes("china") && !src.includes("hongkong");
        });
        return [
          {
            id: url.pathname,
            release: link.text().trim(),
            pageUrl: url.href,
            provenance: "unknown",
            simplifiedLabel,
          },
        ];
      });
  }

  async download(
    pageUrl: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const first = load(
      await this.html(sameOriginUrl(pageUrl, this.baseUrl), signal),
    );
    const next = first("a#down1").attr("href");
    if (next === undefined)
      throw new IntegrationError("zimuku", "invalid-response");
    const second = load(
      await this.html(sameOriginUrl(next, this.baseUrl), signal),
    );
    const final = second("a[rel='nofollow']").attr("href");
    if (final === undefined)
      throw new IntegrationError("zimuku", "invalid-response");
    const approved = allowedSubtitleUrl(
      new URL(final, this.baseUrl).href,
      ZIMUKU_HOSTS,
    );
    const response = await this.pacedRequest(approved, {
      headers: { Referer: sameOriginUrl(pageUrl, this.baseUrl).href },
      ...signalInit(signal),
    });
    return await boundedBytes(response, 32 * 1024 * 1024, "zimuku");
  }

  private async pacedRequest(url: URL, init: RequestInit): Promise<Response> {
    const waitMs =
      this.lastRequestAtMs === null
        ? 0
        : Math.ceil(this.lastRequestAtMs + this.paceMs() - performance.now());
    if (waitMs > 0)
      await delay(
        waitMs,
        undefined,
        init.signal == null ? {} : { signal: init.signal },
      ).catch(() => {
        throw new IntegrationError("zimuku", "unavailable");
      });
    try {
      return await request(this.transport, "zimuku", url, init);
    } finally {
      this.lastRequestAtMs = performance.now();
    }
  }

  private async html(url: URL, signal?: AbortSignal): Promise<string> {
    const response = await this.pacedRequest(url, signalInit(signal));
    const text = new TextDecoder().decode(
      await boundedBytes(response, 2 * 1024 * 1024, "zimuku"),
    );
    if (/yunsuo|Just a moment|challenge-running|验证码/u.test(text))
      throw new IntegrationError("zimuku", "interaction-required");
    return text;
  }
}
