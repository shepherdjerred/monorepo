import { expect, it } from "vitest";
import { replaceFigures } from "#src/capture/suite/embeds.ts";
import { mediaFigure, mediaMarkup } from "#protocol/media-markup.ts";
import { PublicMediaSchema } from "#protocol/media.ts";

const manifest = PublicMediaSchema.parse({
  schema: 1,
  name: "help-mail",
  kind: "image",
  width: 1280,
  height: 720,
  src: "/media/help-mail/original.webp",
  poster: "/media/help-mail/original.webp",
  alt: "Help",
  caption: "Updated help.",
  annotations: [
    {
      kind: "label",
      from: [0.1, 0.2],
      to: [0.1, 0.2],
      text: "Check mail",
      startMs: 0,
      endMs: 1000,
    },
  ],
});
const manifests = new Map([[manifest.name, manifest]]);
const legacy = mediaFigure(manifest).replace(
  "</figcaption>",
  ' <a href="/media/help-mail/annotated.webp">Download annotated image</a>.</figcaption>',
);

it("retains an annotated download when replacing a legacy inline-caption link", () => {
  const rendered = replaceFigures(legacy, manifests);
  expect(rendered).toBe(mediaMarkup(manifest));
  expect(replaceFigures(rendered, manifests)).toBe(rendered);
});

it("replaces a figure that a formatter spread over several MDX lines", () => {
  const formatted = [
    "<div>",
    '  <storm-media data-manifest="/media/help-mail/media.json">',
    "    <figure>",
    '      <img alt="Old" src="/media/help-mail/original.webp" />',
    "      <figcaption>Old caption.</figcaption>",
    "    </figure>",
    "  </storm-media>",
    "</div>",
    "<p>",
    '  <a href="/media/help-mail/annotated.webp" download>',
    "    Download annotated image",
    "  </a>",
    "</p>",
  ].join("\n");
  const rendered = replaceFigures(formatted, manifests);
  expect(rendered.startsWith(mediaFigure(manifest))).toBe(true);
  expect(rendered).toContain('<a href="/media/help-mail/annotated.webp"');
  expect(mediaFigure(manifest)).toContain('decoding="async" />');
});

it("keeps an existing external download without adding a duplicate", () => {
  const download =
    '<p><a href="/media/help-mail/annotated.webp" download>Download annotated image</a></p>';
  expect(replaceFigures(`${legacy}\n${download}`, manifests)).toBe(
    mediaMarkup(manifest),
  );
  expect(replaceFigures(mediaMarkup(manifest), manifests)).toBe(
    mediaMarkup(manifest),
  );
  const formatted =
    '<p>\n<a download href="/media/help-mail/annotated.webp">Existing download</a>\n</p>';
  expect(replaceFigures(`${legacy}\n${formatted}`, manifests)).toBe(
    `${mediaFigure(manifest)}\n${formatted}`,
  );
});
