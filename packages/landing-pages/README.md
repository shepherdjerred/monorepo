# Landing pages

Static Astro site served at `https://public.ts-mc.net` from the `landing-pages`
bucket. It is the shared host for landing and campaign pages, such as ad
destinations, across projects. Each page is an _item_.

| Item        | URL                                         | Purpose                                          |
| ----------- | ------------------------------------------- | ------------------------------------------------ |
| `the-storm` | `https://public.ts-mc.net/the-storm/`       | Pinterest ad destination for The Storm           |
| `the-storm` | `https://public.ts-mc.net/the-storm/about/` | Server details for visitors from community posts |

`https://join.ts-mc.net/` is the about page's own address and the link for
community posts. The static-site origin serves the page there with HTTP 200,
not a redirect: `join.ts-mc.net` is an alias of this site in
`packages/homelab/src/platform-model.json`, and
`packages/homelab/src/cdk8s/src/resources/s3-static-sites/sites.ts` maps its
`/` to `/the-storm/about/`. The page's canonical URL is the join address.

The root lists the items and is not indexed. `404.astro` covers unknown paths.

## Adding an item

1. Create `src/pages/<item>/index.astro` and keep the item's layout, CSS,
   fonts, scripts and images in `src/items/<item>/`.
2. Render through `src/layouts/Base.astro` with `pageKey="<item>"`. It sets
   the head metadata, the optional share image, and the analytics tracker.
3. Add any third-party tracker as `public/<item>/<name>.js`, gated on the
   `public.ts-mc.net` hostname and the `/<item>/` path prefix. Allow its hosts
   in `landingPagesCsp` (`packages/homelab/.../s3-static-sites/sites.ts`) and
   register it in `scripts/checks/check-analytics-sites.ts`.
4. Add the item to the table above and to the root index. Add an
   `http_200_no_redirect` probe for its route in the static-site entry.

## Tracking

`src/layouts/Base.astro` loads the first-party tracker from
`https://t.sjer.red/t.js`. Every event carries `site_key: "landing-pages"` and
the item's `page_key` from the `pageKey` attribute. The client copies `utm_*`
onto the event. `scripts/checks/check-analytics-sites.ts` checks the tag
against `config/analytics-sites.json`.

The Storm pages share:

- An address card with a Java/Bedrock toggle and one copy button for the
  selected edition. Phones and tablets open on Bedrock. Java shows "26.3 &
  older": the server runs 26.3, and ViaBackwards admits older clients. Bedrock
  says "latest version", because its support follows the live Geyser build.
- Addresses from `packages/storm-forum/config/forum.json`. The build fails if
  the Java version stops matching the server image, the Discord invite stops
  matching the docs config, or the BedrockConnect DNS addresses stop matching
  the docs join page.
- analytics events `storm_server_address_copied` and `storm_edition_selected`
  (`edition`), plus `storm_discord_clicked`, `storm_docs_clicked`,
  `storm_join_steps_clicked` and `storm_console_steps_clicked` (`placement`).

Both Storm pages contain join steps and a console section (`#consoles`), so
visitors do not have to leave for the docs. The original landing page also
loads `public/the-storm/pinterest.js`, Scout's shared advertiser tag
`2612722784413`. The tag skips visitors with Do Not Track or Global Privacy
Control set. It sends `pagevisit`, one `lead` the first time an address is
copied, and one `custom` `storm_discord_clicked`. The about page does not load
the advertiser tag.

Both pages report `page_key: "the-storm"`. Tell them apart in analytics by path,
or by `placement`: every about-page value starts with `about-`. Visits to
`https://join.ts-mc.net/` carry that host and the path `/`, with any campaign
parameters, and the same `site_key`.

Ad destination URLs use
`https://public.ts-mc.net/the-storm/?utm_source=pinterest&utm_medium=paid&utm_campaign=the-storm&utm_content=<two-digit-pin-number>`.

## The Storm landing page

Copy stays casual and lowercase, like the ads; visitors arrive from Pinterest,
not from the docs. The design follows the friendly Pinterest set: Outfit and
Lora italic, cream, lilac and sage grounds, and rounded paper frames. The
screenshots are owned January 2015 Storm originals from the same archive as the
ads (the windmill from `@shepherdjerred/storm-theme` brand assets, plus the
clock tower and town house). They are exported as JPEG quality 90, and Astro
generates responsive AVIF and WebP from them.

The page targets every common screen from a 280px folding phone to a 3840px
monitor in Safari, Chrome, Firefox and Edge. Below 960px the address card comes
before the photo, so it is on an ad visitor's first screen; wider screens keep
the content in one centred `--page` column. Styles are inlined, and fonts come
from the installed Fontsource files through Astro's font API with
metric-matched fallbacks, so text paints immediately without a later shift.

## The Storm about page

The about page is for visitors who arrive from community posts and want the
facts before joining. It presents The Storm as vanilla survival with
quality-of-life features. Claims and automatic locks are the primary
protections; towns, quests, the economy, skills, and minigames are optional.
Its facts and FAQ link to the owning player docs rather than duplicating full
reference material.

Copy is sentence case and reads like the player docs: full sentences, "you"
and "we", and facts taken from the docs page each answer links to. Section
headings stand alone, with no label above them and no tag line.

The separate layout and stylesheet use forest and charcoal surfaces, local
Outfit, native FAQ disclosures, and one responsive hero screenshot. It supports
light and dark color preferences, reduced motion, and forced colors, and keeps
the existing address-card and analytics behavior without loading Pinterest.

Astro drops the whitespace when a line of text ends just before an inline
element or expression on the next line, so those lines end with `{" "}`.

## Development

```bash
bun run dev      # http://localhost:4321/the-storm/
bun run build    # astro check, tsc, astro build
bun run deploy   # publish an archive through Delivery
```
