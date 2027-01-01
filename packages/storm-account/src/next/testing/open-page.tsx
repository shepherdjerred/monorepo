import { afterEach, vi } from "vitest";
import { render } from "vitest-browser-react";
import { z } from "zod";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import { mountPageShell } from "@shepherdjerred/storm-theme/testing/page-shell";
import nextHtml from "#page/next.html?raw";
import { webCategories, webSettings } from "#account/server/catalog.ts";
import type { Session, Settings } from "#account/web/trpc.ts";
import {
  fillPalette,
  renderAccountChrome,
} from "#account/next/frame/account-chrome.ts";
import {
  requireElement,
  startAccountPage,
  takeResult,
} from "#account/next/frame/start-page.ts";
import { AccountSite } from "#account/next/site.tsx";
import paletteCss from "#account/next/styles/palette.css?raw";
import "#account/next/styles/site.css";

const SUMMER = new Date("2026-07-15T12:00:00Z");
const PLAYER: Session = {
  playerId: "11111111-1111-4111-8111-111111111111",
  playerName: "MadeUpAlex",
};

/** Every setting at its default, for a made-up player. */
export function sampleSettings(changes: Partial<Settings> = {}): Settings {
  return {
    synced: true,
    categories: webCategories,
    settings: Object.fromEntries(
      [...webSettings.values()].map((setting) => [
        setting.key,
        { status: "available" as const, value: setting.default },
      ]),
    ),
    changes: {},
    ...changes,
  };
}

/** Thrown by an answer to refuse the request, as the server would. */
export class Refusal extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

/** What the server answers to each procedure, given its input. */
export type Answers = Record<string, (input: unknown) => unknown>;

const DEFAULT_ANSWERS: Answers = {
  session: () => PLAYER,
  settings: () => sampleSettings(),
};

const Body = z.string().transform((text): unknown => JSON.parse(text));

function answer(answers: Answers, request: string, body: unknown): Response {
  const url = new URL(request, location.origin);
  const name = url.pathname.replace("/api/trpc/", "");
  const input = url.searchParams.get("input") ?? body;
  try {
    const reply = answers[name] ?? DEFAULT_ANSWERS[name];
    if (reply === undefined) throw new Refusal("NOT_FOUND");
    const data = reply(
      typeof input === "string" ? Body.parse(input) : undefined,
    );
    return Response.json({ result: { data } });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const { code, message } = error;
    return Response.json(
      { error: { message, code: -32_000, data: { code, httpStatus: 400 } } },
      { status: 400 },
    );
  }
}

/** Opens the redesigned site at an address, in its real page HTML. */
export async function openPage(
  address: string,
  options: {
    readonly mode?: "light" | "dark";
    readonly answers?: Answers;
    /** The ways to sign in the server offers, while connected accounts are on. */
    readonly connections?:
      | "minecraft"
      | "minecraft discord"
      | "minecraft discord forum";
  } = {},
) {
  const { mode = "light", answers = {}, connections } = options;
  delete document.documentElement.dataset["connections"];
  delete document.documentElement.dataset["forumSignOut"];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(
      answer(
        answers,
        input instanceof Request ? input.url : String(input),
        init?.body,
      ),
    ),
  );
  history.replaceState(null, "", address);

  mountPageShell(renderAccountChrome(nextHtml, SUMMER), {
    palette: fillPalette(paletteCss, SUMMER),
    mode,
  });
  if (connections !== undefined)
    document.documentElement.dataset["connections"] = connections;
  if (connections?.endsWith("forum") === true)
    document.documentElement.dataset["forumSignOut"] =
      "https://forum.example/sign-out-others/";
  startAccountPage();
  await render(<AccountSite result={takeResult()} />, {
    container: requireElement("#root"),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});
