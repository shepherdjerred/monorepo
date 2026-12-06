export type ParsedHtmlHead = {
  readonly title: string;
  readonly description: string | null;
  readonly canonical: string | null;
  readonly robots: string | null;
  readonly ogTitle: string | null;
  readonly ogDescription: string | null;
  readonly twitterCard: string | null;
  readonly jsonLdBlocks: readonly string[];
};

type MutableHeadState = {
  title: string;
  inTitle: boolean;
  description: string | null;
  canonical: string | null;
  robots: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  twitterCard: string | null;
  jsonLdBlocks: string[];
  inJsonLd: boolean;
  currentJsonLd: string;
};

export function parseHtmlHead(html: string): ParsedHtmlHead {
  const state: MutableHeadState = {
    title: "",
    inTitle: false,
    description: null,
    canonical: null,
    robots: null,
    ogTitle: null,
    ogDescription: null,
    twitterCard: null,
    jsonLdBlocks: [],
    inJsonLd: false,
    currentJsonLd: "",
  };

  const rewriter = new HTMLRewriter()
    .on("title", {
      element(element) {
        state.inTitle = true;
        element.onEndTag(() => {
          state.inTitle = false;
        });
      },
      text(chunk) {
        if (state.inTitle) state.title += chunk.text;
      },
    })
    .on('link[rel="canonical"]', {
      element(element) {
        state.canonical = element.getAttribute("href");
      },
    })
    .on("meta", {
      element(element) {
        const name = element.getAttribute("name")?.toLowerCase();
        const property = element.getAttribute("property")?.toLowerCase();
        const content = element.getAttribute("content");
        if (content === null) return;
        if (name === "description") state.description = content;
        if (name === "robots") state.robots = content;
        if (property === "og:title") state.ogTitle = content;
        if (property === "og:description") state.ogDescription = content;
        if (name === "twitter:card") state.twitterCard = content;
      },
    })
    .on('script[type="application/ld+json"]', {
      element(element) {
        state.inJsonLd = true;
        state.currentJsonLd = "";
        element.onEndTag(() => {
          state.inJsonLd = false;
          state.jsonLdBlocks.push(state.currentJsonLd);
        });
      },
      text(chunk) {
        if (state.inJsonLd) state.currentJsonLd += chunk.text;
      },
    });

  rewriter.transform(html);

  return {
    title: state.title.trim(),
    description: state.description === null ? null : state.description.trim(),
    canonical: state.canonical === null ? null : state.canonical.trim(),
    robots: state.robots === null ? null : state.robots.trim(),
    ogTitle: state.ogTitle === null ? null : state.ogTitle.trim(),
    ogDescription:
      state.ogDescription === null ? null : state.ogDescription.trim(),
    twitterCard: state.twitterCard === null ? null : state.twitterCard.trim(),
    jsonLdBlocks: state.jsonLdBlocks,
  };
}
