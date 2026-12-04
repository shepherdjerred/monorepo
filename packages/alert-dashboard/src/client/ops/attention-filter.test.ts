import { describe, expect, it } from "vitest";

import {
  ATTENTION_PARAM,
  WAITING_PATH,
  attentionFilterPatch,
  parseAttentionFilter,
} from "./attention-filter.ts";

describe("the attention filter parameter", () => {
  it("shows everything unless the value is a known filter", () => {
    expect(parseAttentionFilter({})).toBe("all");
    expect(parseAttentionFilter({ show: "" })).toBe("all");
    expect(parseAttentionFilter({ show: "all" })).toBe("all");
    expect(parseAttentionFilter({ show: "waiting" })).toBe("waiting");
    expect(parseAttentionFilter({ show: "Waiting" })).toBe("all");
    expect(parseAttentionFilter({ show: "everything" })).toBe("all");
  });

  it("links the waiting view as a parameter the parser reads back", () => {
    const url = new URL(WAITING_PATH, "https://hub.example");
    expect(url.pathname).toBe("/");
    expect(
      parseAttentionFilter({
        [ATTENTION_PARAM]: url.searchParams.get(ATTENTION_PARAM),
      }),
    ).toBe("waiting");
  });

  it("sets the waiting filter", () => {
    expect(attentionFilterPatch("waiting")).toEqual({ show: "waiting" });
  });

  it("drops the parameter for the default, leaving the plain Home URL", () => {
    expect(attentionFilterPatch("all")).toEqual({ show: undefined });
  });

  it("changes only its own parameter, so the others are kept", () => {
    expect(Object.keys(attentionFilterPatch("all"))).toEqual(["show"]);
  });
});
