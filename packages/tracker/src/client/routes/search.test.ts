import { describe, expect, test } from "vitest";
import {
  forumSearch,
  hrefWith,
  listSearch,
  parseSearch,
  rootSearch,
  stringifySearch,
} from "./search.ts";

describe("search codec", () => {
  test("repeated keys are lists and every value stays text", () => {
    expect(
      parseSearch("?state=Todo&state=In+progress&priority=1&mine=true&q=1e3"),
    ).toEqual({
      state: ["Todo", "In progress"],
      priority: "1",
      mine: "true",
      q: "1e3",
    });
  });

  test("lists write as repeated keys, in order, and undefined is left out", () => {
    expect(
      stringifySearch({
        team: "AI",
        state: ["Todo", "In progress"],
        peek: undefined,
        hide: [],
      }),
    ).toBe("?team=AI&state=Todo&state=In+progress");
    expect(stringifySearch({ peek: undefined })).toBe("");
    expect(hrefWith("/issues", {})).toBe("/issues");
  });

  test("an address round-trips unchanged", () => {
    const address =
      "team=AI&state=Todo&state=Done&mine=true&label=bug&due=overdue&group=priority&collapsed=0&hide=date&sort=created&dir=asc&peek=AI-1";
    expect(stringifySearch(parseSearch(address))).toBe(`?${address}`);
    expect(stringifySearch(listSearch(parseSearch(address)))).toBe(
      `?${address}`,
    );
  });
});

describe("route search schemas", () => {
  test("a list keeps valid values and drops the rest", () => {
    const search = listSearch(
      parseSearch(
        "urgency=high&urgency=bogus&priority=9&group=bogus&due=someday&sort=votes&subissues=hide",
      ),
    );
    expect(search.urgency).toEqual(["high"]);
    expect(search.priority).toBeUndefined();
    expect(search.group).toBeUndefined();
    expect(search.due).toBeUndefined();
    expect(search.sort).toBe("votes");
    expect(search.subissues).toBe("hide");
  });

  test("a single-valued key reads its first value", () => {
    expect(listSearch(parseSearch("assignee=a&assignee=b")).assignee).toBe("a");
  });

  test("the team and the forum's flags read as before", () => {
    expect(rootSearch(parseSearch("team=SJ")).team).toBe("SJ");
    expect(
      forumSearch(parseSearch("inbox=1&unread=0&kind=question")),
    ).toMatchObject({
      inbox: "1",
      unread: undefined,
      kind: "question",
    });
  });
});
