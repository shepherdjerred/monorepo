import { describe, expect, test } from "vitest";
import {
  extractDeleteHmac,
  extractEditHmac,
  extractReplyHmac,
  extractSubmitFnid,
} from "./html-parser-forms.ts";
import {
  detectHnPageError,
  detectHnWriteRejection,
  extractFaveLink,
  extractFlagLink,
  extractHideLink,
  extractItemIdsFromList,
  extractLoggedInUsername,
  extractUserCookieFromSetCookie,
  extractVoteLink,
  extractVouchLink,
} from "./html-parser.ts";

const ITEM_PAGE_HTML = `
<html><body>
  <span class="pagetop">
    <a id="me" href="user?id=alice_dev">alice_dev</a> (1248) |
    <a id="logout" href="logout?auth=logout-token">logout</a>
  </span>
  <table>
    <tr class="athing" id="40001001">
      <td class="votelinks">
        <a id="up_40001001" href="vote?id=40001001&amp;how=up&amp;auth=vote-auth-1&amp;goto=item%3Fid%3D40001001">
          <div class="votearrow"></div>
        </a>
      </td>
    </tr>
    <tr>
      <td class="subtext">
        <a id="un_40001002" href="vote?id=40001002&amp;how=un&amp;auth=vote-auth-2&amp;goto=item%3Fid%3D40001001">unvote</a> |
        <a href="hide?id=40001001&amp;auth=hide-auth-1&amp;goto=item%3Fid%3D40001001">hide</a> |
        <a href="hide?id=40001002&amp;how=un&amp;auth=hide-auth-2">un-hide</a> |
        <a href="fave?id=40001001&amp;auth=fave-auth-1">favorite</a> |
        <a href="fave?id=40001002&amp;auth=fave-auth-2&amp;un=t">un-favorite</a>
      </td>
    </tr>
  </table>
  <form action="comment" method="post">
    <input type="hidden" name="parent" value="40001001">
    <input type="hidden" name="goto" value="item?id=40001001">
    <input type="hidden" name="hmac" value="reply-hmac-001">
    <textarea name="text"></textarea>
    <input type="submit" value="add comment">
  </form>
</body></html>
`;

function pageWith(text: string): string {
  return `<table><tr class="athing comtr" id="1"><td>${text}</td></tr></table>`;
}

describe("action link extractors", () => {
  test("extracts upvote and unvote links with decoded entities", () => {
    expect(extractVoteLink(ITEM_PAGE_HTML, 40_001_001, "up")).toBe(
      "vote?id=40001001&how=up&auth=vote-auth-1&goto=item%3Fid%3D40001001",
    );
    expect(extractVoteLink(ITEM_PAGE_HTML, 40_001_001, "un")).toBeNull();
    expect(extractVoteLink(ITEM_PAGE_HTML, 40_001_002, "un")).toBe(
      "vote?id=40001002&how=un&auth=vote-auth-2&goto=item%3Fid%3D40001001",
    );
    expect(extractVoteLink(ITEM_PAGE_HTML, 99_999, "up")).toBeNull();
  });

  test("extracts favorite and unfavorite links", () => {
    expect(extractFaveLink(ITEM_PAGE_HTML, 40_001_001, true)).toBe(
      "fave?id=40001001&auth=fave-auth-1",
    );
    expect(extractFaveLink(ITEM_PAGE_HTML, 40_001_001, false)).toBeNull();
    expect(extractFaveLink(ITEM_PAGE_HTML, 40_001_002, false)).toBe(
      "fave?id=40001002&auth=fave-auth-2&un=t",
    );
    expect(extractFaveLink(ITEM_PAGE_HTML, 40_001_002, true)).toBeNull();
  });

  test("extracts hide and unhide links", () => {
    expect(extractHideLink(ITEM_PAGE_HTML, 40_001_001, true)).toBe(
      "hide?id=40001001&auth=hide-auth-1&goto=item%3Fid%3D40001001",
    );
    expect(extractHideLink(ITEM_PAGE_HTML, 40_001_001, false)).toBeNull();
    expect(extractHideLink(ITEM_PAGE_HTML, 40_001_002, false)).toBe(
      "hide?id=40001002&how=un&auth=hide-auth-2",
    );
  });
});

describe("form token extractors", () => {
  test("extracts reply HMAC for matching parent ID only", () => {
    expect(extractReplyHmac(ITEM_PAGE_HTML, 40_001_001)).toBe("reply-hmac-001");
    expect(extractReplyHmac(ITEM_PAGE_HTML, 40_001_002)).toBeNull();
  });

  test("extracts edit and delete HMACs", () => {
    const editHtml = `
      <form class="itemform" action="/xedit" method="post">
        <input type="hidden" name="id" value="40002001">
        <input type="hidden" name="hmac" value="edit-hmac-001">
        <textarea name="text">hello</textarea>
      </form>
    `;
    const deleteHtml = `
      <form method="post" action="/xdelete">
        <input type="hidden" name="id" value="40002001">
        <input type="hidden" name="hmac" value="delete-hmac-001">
        <input type="submit" name="d" value="Yes">
      </form>
    `;
    expect(extractEditHmac(editHtml, 40_002_001)).toBe("edit-hmac-001");
    expect(extractEditHmac(editHtml, 40_002_002)).toBeNull();
    expect(extractDeleteHmac(deleteHtml, 40_002_001)).toBe("delete-hmac-001");
    expect(extractDeleteHmac(deleteHtml, 40_002_002)).toBeNull();
  });

  test("extracts submit fnid and fnop", () => {
    const submitHtml = `
      <form method="post" action="/r">
        <input type="hidden" name="fnid" value="fnid-token-001">
        <input type="hidden" name="fnop" value="submit-page">
        <input type="text" name="title">
      </form>
    `;
    expect(extractSubmitFnid(submitHtml)).toEqual({
      fnid: "fnid-token-001",
      fnop: "submit-page",
    });
    expect(extractSubmitFnid("<form action='/r'></form>")).toBeNull();
  });
});

describe("list, user, error, and cookie extractors", () => {
  test("extracts deduplicated item IDs from upvoted/favorites lists", () => {
    const listHtml = `
      <table>
        <tr class="athing submission" id="40001001"><td>Story</td></tr>
        <tr class="spacer" id="999"><td>Spacer</td></tr>
        <tr class="athing comtr" id="40002001"><td>Comment</td></tr>
        <tr class="athing" id="40001001"><td>Duplicate</td></tr>
        <tr class="athing" id="not-a-number"><td>Invalid</td></tr>
      </table>
    `;
    expect(extractItemIdsFromList(listHtml)).toEqual([40_001_001, 40_002_001]);
  });

  test("extracts logged-in username and karma", () => {
    expect(extractLoggedInUsername(ITEM_PAGE_HTML)).toEqual({
      username: "alice_dev",
      karma: 1248,
    });
    expect(
      extractLoggedInUsername(
        '<a id="me" href="user?id=shepherdjerred">shepherdjerred</a>&nbsp;(<span id="karma">5997</span>)&nbsp;|&nbsp;<a id="logout" href="logout">logout</a>',
      ),
    ).toEqual({ username: "shepherdjerred", karma: 5997 });
    expect(
      extractLoggedInUsername(
        '<a id="me" href="user?id=bob">bob</a> (-5) | logout',
      ),
    ).toEqual({ username: "bob", karma: -5 });
    expect(
      extractLoggedInUsername('<a id="me" href="user?id=bob">bob</a> | logout'),
    ).toEqual({ username: "bob", karma: null });
    expect(
      extractLoggedInUsername('<a href="login?goto=news">login</a>'),
    ).toBeNull();
  });

  test("detects HN page errors accurately", () => {
    expect(detectHnPageError("<html><body>Bad login.</body></html>", 200)).toBe(
      "bad_login",
    );
    expect(detectHnPageError("You have to be logged in to vote.", 200)).toBe(
      "session_expired",
    );
    expect(detectHnPageError('<div class="g-recaptcha"></div>', 200)).toBe(
      "captcha",
    );
    expect(
      detectHnPageError(
        "Sorry, we're not able to serve your requests this quickly.",
        200,
      ),
    ).toBe("rate_limited");
    expect(detectHnPageError("Too many requests", 429)).toBe("rate_limited");
    expect(detectHnPageError("Forbidden", 403)).toBe("rate_limited");
    expect(detectHnPageError(ITEM_PAGE_HTML, 200)).toBeNull();
    expect(
      detectHnWriteRejection(
        "<html><body>That item can't be edited.</body></html>",
      ),
    ).toBe("can't be edited");
    expect(
      detectHnWriteRejection(
        "<html><body>That item can't be deleted.</body></html>",
      ),
    ).toBe("can't be deleted");
    expect(detectHnWriteRejection(ITEM_PAGE_HTML)).toBeNull();
  });

  test("ignores error phrases written by users on story and comment pages", () => {
    for (const text of [
      "Solving a captcha with an LLM",
      "&lt;div class=&quot;g-recaptcha&quot;&gt;",
      "Slow down, this rate limit is too fast",
      "Bad login. You have to be logged in to vote",
    ]) {
      expect(detectHnPageError(pageWith(text), 200)).toBeNull();
    }
    expect(detectHnPageError(pageWith("ordinary"), 429)).toBe("rate_limited");
    expect(
      detectHnPageError(
        `${pageWith("ordinary")}<div class="g-recaptcha"></div>`,
        200,
      ),
    ).toBe("captcha");
  });

  test("extracts user cookie from Set-Cookie headers and rejects expired/deleted cookies", () => {
    const headers = new Headers();
    headers.append("Set-Cookie", "other=1; Path=/");
    headers.append(
      "Set-Cookie",
      "user=alice_dev&token-val-1; HttpOnly; Secure; Path=/",
    );
    expect(extractUserCookieFromSetCookie(headers)).toEqual({
      username: "alice_dev",
      cookie: "alice_dev&token-val-1",
    });

    const deletedHeaders = new Headers({
      "Set-Cookie": "user=deleted; Max-Age=0; Path=/",
    });
    expect(extractUserCookieFromSetCookie(deletedHeaders)).toBeNull();

    const emptyHeaders = new Headers();
    expect(extractUserCookieFromSetCookie(emptyHeaders)).toBeNull();
  });

  test("extracts downvote, flag, unflag, and vouch links", () => {
    const modHtml = `
      <a id="down_40002001" href="vote?id=40002001&amp;how=down&amp;auth=down-tok">down</a>
      <a href="flag?id=40001001&amp;auth=flag-tok">flag</a>
      <a href="flag?id=40001001&amp;how=un&amp;auth=unflag-tok">unflag</a>
      <a href="vouch?id=40001001&amp;auth=vouch-tok">vouch</a>
    `;
    expect(extractVoteLink(modHtml, 40_002_001, "down")).toBe(
      "vote?id=40002001&how=down&auth=down-tok",
    );
    expect(extractFlagLink(modHtml, 40_001_001, true)).toBe(
      "flag?id=40001001&auth=flag-tok",
    );
    expect(extractFlagLink(modHtml, 40_001_001, false)).toBe(
      "flag?id=40001001&how=un&auth=unflag-tok",
    );
    expect(extractVouchLink(modHtml, 40_001_001)).toBe(
      "vouch?id=40001001&auth=vouch-tok",
    );
  });
});
