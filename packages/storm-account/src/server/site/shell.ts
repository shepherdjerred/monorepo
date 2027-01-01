import {
  resolveTheme,
  savedPreferences,
  themeCatalog,
} from "@shepherdjerred/storm-theme";
import { html, raw } from "hono/html";
import type { Shell } from "#account/server/pages.ts";

const PLACES = /__PAGE_TITLE__|<!-- account:(?:body|links) -->/u;

/**
 * The redesigned site's frame, from the built page.html. The frame has no script,
 * so this does what the theme's script does elsewhere: it applies the visitor's
 * saved appearance.
 *
 * Never add a script to a page whose address can hold a sign-in link. Only the
 * page "Continue to The Storm Forum?" has one: its address never holds such a
 * link, and the script reads no address and sends nothing. See `addSubmitOnce`.
 */
export function themedShell(
  built: string,
  { cookie, now, connected }: { cookie: string; now: Date; connected: boolean },
): Shell {
  const { appearance, theme: choice } = savedPreferences(cookie, "local");
  const id = resolveTheme(choice, true, now);
  const theme = themeCatalog.themes.find((entry) => entry.id === id);
  if (theme === undefined) throw new Error("Missing Storm theme");
  const logo = theme.logos[appearance === "dark" ? "dark" : "light"];
  const [start, toBody, toLinks, end] = built
    .replace(
      / data-storm-theme="[^"]*"/u,
      ` data-storm-theme="${id}" data-storm-appearance="${appearance}"`,
    )
    .replaceAll(
      /(?<image>data-storm-logo\s+src="\/storm\/)[^"]*/gu,
      `$<image>${logo}`,
    )
    .split(PLACES);
  if (
    start === undefined ||
    toBody === undefined ||
    toLinks === undefined ||
    end === undefined
  )
    throw new Error("The built page.html is missing a place to fill");
  const links = connected
    ? html`<li><a href="/accounts">Connected accounts</a></li>`
    : "";
  return ({ title, body }) =>
    html`${raw(start)}${title}${raw(toBody)}${body}${raw(toLinks)}${links}${raw(end)}`;
}
