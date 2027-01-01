import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { failOnConsoleErrors } from "@shepherdjerred/storm-theme/testing/console-errors";
import type { Overview, PendingChange } from "#account/web/trpc.ts";
import { browser } from "#account/next/frame/browser.ts";
import { openPage, type Answers } from "#account/next/testing/open-page.tsx";

type Account = Extract<Overview, { signedIn: true }>;
type Preview = NonNullable<PendingChange["preview"]>;

const PLAYER = { kind: "minecraft", name: "MadeUpAlex" } as const;
const DISCORD = { kind: "discord", name: "made_up" } as const;
const LINK: PendingChange = {
  action: "link",
  kind: "discord",
  expiresAt: 1_800_000_600,
  needs: ["own", "added"],
  preview: null,
};
const PREVIEW: Preview = {
  id: "preview-1",
  outcome: "link",
  yours: [PLAYER],
  theirs: [DISCORD],
  conflicts: [],
};

function onlyMinecraft(changes: Partial<Account> = {}): Account {
  return {
    signedIn: true,
    startedWithDiscord: false,
    signedInWith: "minecraft",
    methods: [{ ...PLAYER, canUnlink: false }],
    ...changes,
  };
}
const both = (changes: Partial<Account> = {}) =>
  onlyMinecraft({
    methods: [
      { ...DISCORD, name: null, canUnlink: true },
      { ...PLAYER, canUnlink: true },
    ],
    ...changes,
  });

/** What the server would say, and what the page asked of it. */
class Server {
  account: Overview = onlyMinecraft();
  pending: PendingChange | null = null;
  confirmed: { status: string; signedIn: boolean } = {
    status: "linked",
    signedIn: true,
  };
  signedOut: { status: string; ended: "linked" | null } = {
    status: "everywhere",
    ended: null,
  };
  readonly asked: [name: string, input: unknown][] = [];

  readonly answers: Answers = {
    "connections.list": () => this.account,
    "connections.pending": () => this.pending,
    "connections.recent": () => [
      { id: 2, at: 1_800_000_000, action: "link", kind: "discord" },
      { id: 1, at: 1_790_000_000, action: "link", kind: "minecraft" },
    ],
    ...this.#recorded("connections.startLink", () => {
      this.pending = LINK;
      return { status: "started" };
    }),
    ...this.#recorded("connections.startUnlink", () => {
      this.pending = { ...LINK, action: "unlink", needs: ["own"] };
      return { status: "started" };
    }),
    ...this.#recorded("connections.proveWithDiscord", () => ({
      url: "https://discord.example/prove",
    })),
    ...this.#recorded("startDiscordSignIn", () => ({
      url: "https://discord.example/sign-in",
    })),
    ...this.#recorded("forum.startSignIn", () => ({
      url: "https://forum.example/sign-in",
    })),
    ...this.#recorded("forum.prove", () => ({
      url: "https://forum.example/prove",
    })),
    ...this.#recorded("forum.startLink", () => {
      this.pending = { ...LINK, kind: "forum" };
      return { status: "started" };
    }),
    ...this.#recorded("forum.startUnlink", () => {
      this.pending = {
        ...LINK,
        kind: "forum",
        action: "unlink",
        needs: ["own"],
      };
      return { status: "started" };
    }),
    ...this.#recorded("connections.confirm", () => {
      if (this.confirmed.status !== "changed") this.pending = null;
      return this.confirmed;
    }),
    ...this.#recorded("connections.cancel", () => {
      this.pending = null;
      return null;
    }),
    ...this.#recorded("connections.signOutEverywhere", () => {
      this.account = { signedIn: false, ended: this.signedOut.ended };
      return this.signedOut;
    }),
  };

  #recorded(name: string, answer: () => unknown): Answers {
    return {
      [name]: (input) => {
        this.asked.push([name, input]);
        return answer();
      },
    };
  }
}

const heading = (name: string | RegExp, level = 2) =>
  page.getByRole("heading", {
    level,
    name,
    ...(typeof name === "string" ? { exact: true } : {}),
  });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const text = (words: string | RegExp) => page.getByText(words);
const show = async (server: Server, address = "/accounts") =>
  openPage(address, {
    answers: server.answers,
    connections: "minecraft discord",
  });

const openWithForum = async (mode: "light" | "dark" = "light") =>
  openPage("/accounts", {
    mode,
    answers: server.answers,
    connections: "minecraft discord forum",
  });

let server: Server;
const goTo = vi.spyOn(browser, "goTo").mockReturnValue();

failOnConsoleErrors();
beforeEach(async () => {
  server = new Server();
  goTo.mockReset().mockReturnValue();
  await page.viewport(1440, 900);
});
afterEach(() => {
  history.replaceState(null, "", "/");
});

describe("the page", () => {
  test.each([
    ["light", 1440],
    ["light", 390],
    ["dark", 1440],
    ["dark", 390],
  ] as const)("fits and passes axe in %s at %s wide", async (mode, width) => {
    await page.viewport(width, 844);
    server.account = both();
    server.pending = LINK;
    await openPage("/accounts?connect=wrong", {
      mode,
      answers: server.answers,
      connections: "minecraft discord",
    });
    await expect.element(heading("Connected accounts", 1)).toBeVisible();
    await expect.element(text("Discord connected")).toBeVisible();
    await expectAccessible();
    expect(document.documentElement.scrollWidth).toBe(width);
  });

  test("the last way to sign in can't be removed", async () => {
    await show(server);
    await expect
      .element(text(/This is your only way to sign in/u))
      .toBeVisible();
    expect(button("Remove Minecraft").elements()).toEqual([]);
    await expect.element(button("Connect Discord")).toBeVisible();
    // Nothing offers a forum account, which can't be used yet.
    expect(page.getByRole("main").getByText(/forum/iu).elements()).toHaveLength(
      0,
    );
  });

  test("without a Discord secret, Discord isn't offered", async () => {
    await openPage("/accounts", {
      answers: server.answers,
      connections: "minecraft",
    });
    await expect.element(heading("Minecraft", 3)).toBeVisible();
    expect(button("Connect Discord").elements()).toEqual([]);
  });

  test("someone new from Discord hears that this is a new account", async () => {
    server.account = onlyMinecraft({
      startedWithDiscord: true,
      signedInWith: "discord",
      methods: [{ ...DISCORD, canUnlink: false }],
    });
    await openPage("/accounts", {
      answers: { ...server.answers, session: () => null },
      connections: "minecraft discord",
    });
    await expect.element(heading("This is a new account")).toBeVisible();
    await expect.element(button("Connect Minecraft")).toBeVisible();
  });
});

describe("a forum account", () => {
  const removal = {
    id: "removal-1",
    username: "Alex and Minecraft",
    userNumber: "7654321",
    expiresAt: 1_800_000_600,
    outcome: "remove",
  };
  const startRemoval = vi.fn(() => ({ url: "https://forum.example/pass" }));

  test("is named before it is connected", async () => {
    server.pending = {
      ...LINK,
      kind: "forum",
      needs: [],
      preview: {
        ...PREVIEW,
        theirs: [
          {
            kind: "forum",
            name: "<b>Alex</b> and Minecraft",
            userNumber: "7654321",
          },
        ],
      },
    };
    await show(server, "/accounts?connect=confirm");
    await expect.element(heading("Connect your forum account?")).toBeVisible();
    const name = text("<b>Alex</b> and Minecraft");
    await expect.element(name).toBeVisible();
    expect(name.element().tagName).toBe("BDI");
    await expect.element(text("Forum member number 7654321:")).toBeVisible();
  });

  test("that isn't enough can be taken out instead", async () => {
    await openPage("/accounts?connect=forum", {
      answers: { ...server.answers, "forum.startRemoval": startRemoval },
      connections: "minecraft discord forum",
    });
    await expect
      .element(text(/sign in with the forum again to remove/u))
      .toBeVisible();
    await button("Remove my forum account").click();
    await vi.waitFor(() => {
      expect(goTo).toHaveBeenCalledWith("https://forum.example/pass");
    });
  });

  test.each([
    ["light", 1440, "Alex and Minecraft"],
    ["dark", 390, "W".repeat(50)],
  ] as const)(
    "is removed without a session, in %s at %s wide",
    async (mode, width, username) => {
      await page.viewport(width, 844);
      let waiting: typeof removal | null = { ...removal, username };
      const confirmed = vi.fn(() => {
        waiting = null;
        return { status: "removed", next: "https://forum.example/end" };
      });
      await openPage("/accounts?connect=forum-removal", {
        mode,
        answers: {
          "forum.removal": () => waiting,
          "forum.confirmRemoval": confirmed,
        },
        connections: "minecraft discord forum",
      });
      await expect.element(heading("Remove this forum account?")).toBeVisible();
      await expect
        .element(page.getByText(username, { exact: true }))
        .toBeVisible();
      await expectAccessible();
      expect(document.documentElement.scrollWidth).toBe(width);
      await button("Remove forum account").click();
      await expect
        .element(heading("Your forum account is removed"))
        .toBeVisible();
      expect(confirmed).toHaveBeenCalledWith({ id: "removal-1" });
      expect(button("Remove forum account").elements()).toEqual([]);
      // It goes on by itself, and the link stays for someone who comes back.
      expect(goTo).toHaveBeenCalledWith("https://forum.example/end");
      await expect
        .element(page.getByRole("link", { name: "Continue on the forum" }))
        .toHaveAttribute("href", "https://forum.example/end");
      await expectAccessible();
    },
  );

  test("with a name we can't show gets a plain message", async () => {
    server.account = { signedIn: false, ended: null };
    await show(server, "/accounts?connect=forum-name");
    await expect
      .element(heading("Your forum name can't be used here"))
      .toBeVisible();
  });

  test("says how to start when nothing is waiting", async () => {
    await openPage("/accounts?connect=forum-removal", {
      answers: { "forum.removal": () => null },
      connections: "minecraft discord forum",
    });
    await expect
      .element(heading("Show which forum account is yours"))
      .toBeVisible();
    await expect.element(button("Remove my forum account")).toBeVisible();
  });
});

test.each(["forum", "forum-removal"])(
  "offers no removal at ?connect=%s while the forum can't be used",
  async (result) => {
    await show(server, `/accounts?connect=${result}`);
    await expect
      .element(heading("The forum can't be used right now"))
      .toBeVisible();
    await expect.element(heading("Ways to sign in")).toBeVisible();
    expect(button("Remove my forum account").elements()).toEqual([]);
  },
);

describe("while the forum can be used", () => {
  const FORUM = { kind: "forum", name: null, canUnlink: true } as const;

  test.each([
    ["light", 1440],
    ["light", 390],
    ["dark", 1440],
    ["dark", 390],
  ] as const)(
    "both pages fit and pass axe in %s at %s wide",
    async (mode, width) => {
      await page.viewport(width, 844);
      await openWithForum(mode);
      await button("Connect your forum account").click();
      await expect.element(button("Check with the forum")).toBeVisible();
      await expectAccessible();
      expect(document.documentElement.scrollWidth).toBe(width);

      server.account = { signedIn: false, ended: null };
      await openWithForum(mode);
      await expect.element(button("Sign in with the forum")).toBeVisible();
      await expectAccessible();
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );

  test("signs in there, or removes a link someone else made", async () => {
    server.account = { signedIn: false, ended: null };
    await openWithForum();
    await expect
      .element(page.getByRole("link", { name: "Remove it" }))
      .toHaveAttribute("href", "/accounts?connect=forum-removal");
    await button("Sign in with the forum").click();
    await vi.waitFor(() => {
      expect(goTo).toHaveBeenCalledWith("https://forum.example/sign-in");
    });
  });

  test("connects a forum user with the forum's own procedures", async () => {
    await openWithForum();
    await button("Connect your forum account").click();
    const change = page.getByRole("group", {
      name: "Connect your forum account",
    });
    await expect
      .element(heading(/^Show that the forum account is yours/u, 3))
      .toBeVisible();
    await expect.element(change).toHaveFocus();
    await expect
      .element(text(/signing in to the forum\? Go back to that page/u))
      .toBeVisible();
    await button("Check with the forum").click();
    await vi.waitFor(() => {
      expect(goTo).toHaveBeenCalledWith("https://forum.example/prove");
    });
    expect(server.asked.map(([name]) => name)).toEqual([
      "forum.startLink",
      "forum.prove",
    ]);
  });

  test("removes it, then leads on to the forum's other sessions", async () => {
    server.account = onlyMinecraft({
      methods: [{ ...PLAYER, canUnlink: true }, FORUM],
    });
    await openWithForum();
    await button("Remove your forum account").click();
    await expect.element(button("Check with the forum")).toBeVisible();
    server.pending = {
      ...LINK,
      kind: "forum",
      action: "unlink",
      needs: [],
      preview: {
        ...PREVIEW,
        outcome: "unlink",
        yours: [PLAYER, { kind: "forum", name: null }],
        theirs: [],
      },
    };
    server.confirmed = { status: "unlinked", signedIn: true };
    await openWithForum();
    await button("Remove your forum account").click();
    await expect
      .element(heading("Your forum account is removed"))
      .toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Continue on the forum" }))
      .toHaveAttribute("href", "https://forum.example/sign-out-others/");
    await expect
      .element(page.getByRole("link", { name: "Continue on the forum" }))
      .toHaveStyle({ textDecorationLine: "none" });
    expect(server.asked.map(([name]) => name)).toEqual([
      "forum.startUnlink",
      "connections.confirm",
    ]);
  });

  test("still leads there when the removal signs this browser out", async () => {
    server.account = onlyMinecraft({
      signedInWith: "forum",
      methods: [{ ...PLAYER, canUnlink: true }, FORUM],
    });
    server.pending = {
      ...LINK,
      kind: "forum",
      action: "unlink",
      needs: [],
      preview: {
        ...PREVIEW,
        outcome: "unlink",
        yours: [PLAYER, { kind: "forum", name: null }],
        theirs: [],
      },
    };
    await openWithForum();
    await expect.element(button("Remove your forum account")).toBeVisible();
    server.account = { signedIn: false, ended: "unlinked" };
    server.confirmed = { status: "unlinked", signedIn: false };
    await button("Remove your forum account").click();
    await expect.element(heading("Sign in from Minecraft")).toBeVisible();
    await expect
      .element(heading("Your forum account is removed"))
      .toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Continue on the forum" }))
      .toHaveAttribute("href", "https://forum.example/sign-out-others/");
  });

  test("doesn't count as proof for an account that has more", async () => {
    server.account = onlyMinecraft({
      methods: [{ ...PLAYER, canUnlink: true }, FORUM],
    });
    server.pending = LINK;
    await openWithForum();
    await expect.element(button("Check with Discord")).toBeVisible();
    expect(button("Check with the forum").elements()).toEqual([]);
  });

  test("is proof for an account with nothing else", async () => {
    server.account = onlyMinecraft({
      signedInWith: "forum",
      methods: [{ ...FORUM, canUnlink: false }],
    });
    server.pending = LINK;
    await openPage("/accounts", {
      answers: { ...server.answers, session: () => null },
      connections: "minecraft discord forum",
    });
    await expect.element(button("Check with the forum")).toBeVisible();
    await expect
      .element(text("Signed in with the forum").first())
      .toBeInTheDocument();
  });
});

describe("connecting Discord", () => {
  test("asks for both proofs, then says exactly what changes", async () => {
    await show(server);
    await button("Connect Discord").click();
    const change = page.getByRole("group", { name: "Connect Discord" });
    await expect.element(change).toHaveFocus();
    expect(server.asked).toEqual([
      ["connections.startLink", { kind: "discord" }],
    ]);
    await expect.element(change.getByText("/connect")).toBeVisible();
    await expect
      .element(change.getByRole("link", { name: "Enter the code" }).first())
      .toHaveAttribute("href", "/connect/code");
    await button("Check with Discord").click();
    await vi.waitFor(() => {
      expect(goTo).toHaveBeenCalledWith("https://discord.example/prove");
    });

    server.pending = { ...LINK, needs: [], preview: PREVIEW };
    await show(server, "/accounts?connect=confirm");
    await expect.element(heading("Connect Discord made_up?")).toBeVisible();
    await expect
      .element(
        text(
          "Your account has Minecraft MadeUpAlex. It gets Discord made_up too, and either one signs you in.",
        ),
      )
      .toBeVisible();
    server.account = both();
    await button("Connect Discord").click();
    await expect.element(heading("Discord is connected")).toBeVisible();
    expect(server.asked.at(-1)).toEqual([
      "connections.confirm",
      { previewId: "preview-1" },
    ]);
    await expect.element(button("Remove Discord")).toBeVisible();
  });

  test("a merge names everyone involved", async () => {
    server.pending = {
      ...LINK,
      needs: [],
      preview: { ...PREVIEW, outcome: "merge" },
    };
    server.confirmed = { status: "merged", signedIn: true };
    await show(server);
    await expect.element(heading("Merge two accounts?")).toBeVisible();
    await expect
      .element(
        text(
          "The two become one account with Minecraft MadeUpAlex and Discord made_up. Any of them signs you in.",
        ),
      )
      .toBeVisible();
    await expectAccessible();
    await button("Merge accounts").click();
    await expect.element(heading("Your accounts are merged")).toBeVisible();
  });

  test("two accounts with the same kind can't be merged", async () => {
    server.pending = {
      ...LINK,
      needs: [],
      preview: {
        ...PREVIEW,
        outcome: "kind-conflict",
        conflicts: ["minecraft"],
      },
    };
    await show(server);
    await expect
      .element(text(/Both have Minecraft, and an account can have only one/u))
      .toBeVisible();
    expect(button("Merge accounts").elements()).toEqual([]);
    await button("Close").click();
    await expect.element(button("Close")).not.toBeInTheDocument();
    expect(server.asked).toEqual([["connections.cancel", undefined]]);
  });

  test("a change that moved on is shown again, not done", async () => {
    server.pending = { ...LINK, needs: [], preview: PREVIEW };
    server.confirmed = { status: "changed", signedIn: true };
    await show(server);
    await button("Connect Discord").click();
    await expect.element(heading("Something changed meanwhile")).toBeVisible();
    await expect.element(heading("Connect Discord made_up?")).toBeVisible();
  });

  test("a change that closed elsewhere shows what the account has now", async () => {
    server.pending = LINK;
    await show(server);
    await expect.element(button("Cancel").first()).toBeVisible();
    // Another tab finished it.
    server.pending = null;
    server.account = both();
    await expect
      .element(heading("This change is no longer open here"), { timeout: 8000 })
      .toBeVisible();
    await expect.element(button("Remove Discord")).toBeVisible();
  });
});

test("removing a method says when it signs this browser out", async () => {
  server.account = both({ signedInWith: "discord" });
  await show(server);
  await button("Remove Discord").click();
  server.pending = {
    ...LINK,
    action: "unlink",
    needs: [],
    preview: {
      ...PREVIEW,
      outcome: "unlink",
      yours: [DISCORD, PLAYER],
      theirs: [],
    },
  };
  await show(server);
  await expect.element(heading("Remove Discord made_up?")).toBeVisible();
  await expect.element(text(/including this one/u)).toBeVisible();
  server.account = { signedIn: false, ended: "unlinked" };
  server.confirmed = { status: "unlinked", signedIn: false };
  await button("Remove Discord").click();
  await expect.element(heading("Discord is removed")).toBeVisible();
  await expect.element(heading("Sign in from Minecraft")).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Enter the code" }))
    .toHaveAttribute("href", "/code");
});

test.each([
  ["connect=start", "Start again"],
  ["connect=expired", "That link doesn't work any more"],
  ["connect=wrong", "That account isn't part of this change"],
  ["login=cancelled", "You cancelled at Discord"],
  ["login=failed", "Discord sign-in didn't work"],
  ["login=busy", "Too many people are signing in"],
  ["login=expired", "That didn't work in time"],
])("explains %s once", async (query, title) => {
  await show(server, `/accounts?${query}`);
  await expect.element(heading(title)).toBeVisible();
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(location.search).toBe("");
});

test.each(["connect=constructor", "login=toString"])(
  "%s is no result",
  async (query) => {
    await show(server, `/accounts?${query}`);
    await expect.element(heading("Connected accounts", 1)).toBeVisible();
    expect(page.getByRole("alert").elements()).toEqual([]);
  },
);

test("proof of a different account offers to start again", async () => {
  server.pending = { ...LINK, needs: ["own"] };
  await show(server, "/accounts?connect=different");
  await expect.element(heading("That is a different account")).toBeVisible();
  await expect
    .element(
      text(
        "This change already has another account's proof. Start again to use this one. Nothing has changed.",
      ),
    )
    .toBeVisible();
  await button("Start again").click();
  await expect
    .element(heading("That is a different account"))
    .not.toBeInTheDocument();
  expect(server.asked).toEqual([
    ["connections.startLink", { kind: "discord" }],
  ]);
});

test("signing out everywhere asks first", async () => {
  await show(server);
  await button("Sign out everywhere").click();
  const dialog = page.getByRole("dialog", { name: "Sign out everywhere?" });
  await expect
    .element(dialog.getByRole("button", { name: "Cancel" }))
    .toHaveFocus();
  await expectAccessible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(server.asked).toEqual([]);
  await button("Sign out everywhere").click();
  await dialog.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect.element(heading("You're signed out everywhere")).toBeVisible();
  await expect.element(heading("Sign in with Discord")).toBeVisible();
});

test("signing out from Discord says that Minecraft stays signed in", async () => {
  server.account = both({ signedInWith: "discord" });
  server.signedOut = { status: "all-but-minecraft", ended: null };
  await show(server);
  const name = "Sign out browsers that used Discord";
  const stays =
    /Browsers signed in from Minecraft stay signed in\. To sign those out too, sign in from Minecraft first\./u;
  await expect.element(text(stays).first()).toBeVisible();
  await button(name).click();
  const dialog = page.getByRole("dialog", { name: `${name}?` });
  await expect.element(dialog.getByText(stays)).toBeVisible();
  await expectAccessible();
  await dialog.getByRole("button", { name }).click();
  await expect
    .element(heading("Browsers that used Discord are signed out"))
    .toBeVisible();
  await expect.element(text(stays)).toBeVisible();
  expect(text(/everywhere/iu).elements()).toEqual([]);
});

test("Discord alone signs out everywhere", async () => {
  server.account = onlyMinecraft({
    signedInWith: "discord",
    methods: [{ ...DISCORD, canUnlink: false }],
  });
  await show(server);
  await expect.element(button("Sign out everywhere")).toBeVisible();
});

test.each([
  ["linked", "You were signed out"],
  [null, "This browser was already signed out"],
] as const)(
  "a browser that was already signed out (%s) is told so",
  async (ended, title) => {
    server.signedOut = { status: "not-signed-in", ended };
    await show(server);
    await button("Sign out everywhere").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Sign out everywhere" })
      .click();
    await expect.element(heading(title)).toBeVisible();
    expect(heading("You're signed out everywhere").elements()).toEqual([]);
  },
);

const showSettings = async (account: Overview, address = "/settings") => {
  server.account = account;
  await openPage(address, {
    answers: { ...server.answers, session: () => null },
    connections: "minecraft discord",
  });
};

describe("the settings page while accounts can be connected", () => {
  test("sends someone without a player to connect one", async () => {
    await showSettings(
      onlyMinecraft({
        signedInWith: "discord",
        methods: [{ ...DISCORD, canUnlink: false }],
      }),
    );
    await expect
      .element(
        page.getByRole("link", { name: "Connect your Minecraft player" }),
      )
      .toHaveAttribute("href", "/accounts");
    await expectAccessible();
  });

  test("says why a browser was signed out", async () => {
    await showSettings({ signedIn: false, ended: "merged" });
    await expect
      .element(text(/Your account was merged with another/u))
      .toBeVisible();
  });

  test("offers Discord, and says what went wrong with it", async () => {
    await showSettings(
      { signedIn: false, ended: null },
      "/settings?login=busy",
    );
    await expect
      .element(heading("Too many people are signing in"))
      .toBeVisible();
    await button("Sign in with Discord").click();
    await vi.waitFor(() => {
      expect(goTo).toHaveBeenCalledWith("https://discord.example/sign-in");
    });
  });
});
