import { describe, expect, test } from "vitest";
import {
  queryTerms,
  rankCommands,
  type SearchableCommand,
} from "./command-search.ts";

const command = (
  name: string,
  aliases: string[],
  summary: string,
  usage: [string, string][],
): SearchableCommand => ({
  name,
  aliases,
  summary,
  usage: usage.map(([syntax, does]) => ({ syntax, does })),
});

const commands: SearchableCommand[] = [
  command("home", [], "Go to one of your homes.", [
    ["/home", "Go to your default home."],
    ["/home <name>", "Go to a named home."],
  ]),
  command("homes", [], "List your homes.", [["/homes", "List your homes."]]),
  command("sethome", ["createhome"], "Save a home where you stand.", [
    ["/sethome [name]", "Save a home."],
  ]),
  command("delhome", ["remhome"], "Delete a home.", [
    ["/delhome <name>", "Delete the named home."],
  ]),
  command("tc", ["townchat"], "Chat with your town.", [
    ["/tc [message]", "Switch your chat to Town."],
  ]),
  command("snd", ["searchanddestroy"], "Play Search and Destroy.", [
    ["/snd teamchat", "Toggle team chat. Also: tc."],
    ["/snd join|leave", "Join or leave. Also: j, l."],
  ]),
  command("ticket", ["report"], "Open a ticket for staff.", [
    ["/ticket <what happened>", "Create a ticket for staff."],
  ]),
  command("balance", ["bal", "money"], "Check your crystals.", [
    ["/balance [player]", "Show a balance."],
  ]),
];

const names = (query: string): string[] =>
  rankCommands(query, commands).map((ranked) => ranked.command.name);

describe("queryTerms", () => {
  test("lowercases, splits and drops leading slashes", () => {
    expect(queryTerms("  /Home  SET ")).toEqual(["home", "set"]);
    expect(queryTerms("   ")).toEqual([]);
  });
});

describe("rankCommands", () => {
  test("puts an exact name first, then prefixes, then substrings", () => {
    expect(names("home")).toEqual(["home", "homes", "delhome", "sethome"]);
    expect(names("/home")[0]).toBe("home");
  });

  test("finds a command by alias", () => {
    expect(names("money")).toEqual(["balance"]);
    expect(names("townchat")[0]).toBe("tc");
  });

  test("ranks an exact alias above a primary name starting with the same letters", () => {
    const rankedNames = rankCommands("pl", [
      command("plot", [], "Manage your plot.", [["/plot", "Open plot tools."]]),
      command("plugins", ["pl"], "List plugins.", [
        ["/plugins", "Show the plugin list."],
      ]),
    ]).map((ranked) => ranked.command.name);
    expect(rankedNames).toEqual(["plugins", "plot"]);
  });

  test("matches names as a subsequence", () => {
    expect(names("sthome")).toEqual(["sethome"]);
  });

  test("ranks a shorthand in a usage description above a scattered name match", () => {
    expect(names("tc")).toEqual(["tc", "snd", "ticket"]);
  });

  test("searches usage syntax and summaries", () => {
    expect(names("teamchat")).toEqual(["snd"]);
    expect(names("crystals")).toEqual(["balance"]);
  });

  test("requires every term to match", () => {
    expect(names("home named")).toEqual(["home", "delhome"]);
    expect(names("home zzz")).toEqual([]);
  });

  test("returns nothing for an empty query", () => {
    expect(names("")).toEqual([]);
  });
});
