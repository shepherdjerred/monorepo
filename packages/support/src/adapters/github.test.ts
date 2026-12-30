import { describe, expect, test } from "vitest";
import { SCOUT_SUPPORT_LABEL } from "@shepherdjerred/ops-model/support/github.ts";
import { mapGitHubSupportEvent } from "./github.ts";

const repository = {
  full_name: "shepherdjerred/monorepo",
  private: false,
  visibility: "public",
};
const visitor = { id: 219_090, login: "visitor", type: "User" };
const issue = {
  number: 752,
  body: "I am looking for per-channel filters.",
  title: "Support question",
  user: visitor,
  author_association: "NONE",
  labels: [{ name: SCOUT_SUPPORT_LABEL }],
};
const comment = {
  id: 39_623,
  user: { id: 181_008, login: "reader", type: "User" },
  body: "I have the same question.",
  author_association: "CONTRIBUTOR",
};
const opened = { action: "opened", issue, repository };
const commented = { action: "created", comment, issue, repository };
const opening = (payload: unknown) =>
  mapGitHubSupportEvent({ event: "issues", environment: "prod", payload });
const commenting = (payload: unknown) =>
  mapGitHubSupportEvent({
    event: "issue_comment",
    environment: "prod",
    payload,
  });

describe("Scout GitHub Support intake", () => {
  test("imports an external issue once across opened and labeled events", () => {
    const result = opening(opened);
    expect(result).toEqual({
      product: "scout",
      environment: "prod",
      channel: "github-issue",
      eventId: "github:shepherdjerred/monorepo:752:opened",
      conversationId: "https://github.com/shepherdjerred/monorepo/issues/752",
      requesterId: "github:user:219090",
      requester: "visitor",
      author: "visitor",
      title: issue.title,
      body: issue.body,
      kind: "question",
      context: {},
    });
    const labelEvent = {
      ...opened,
      action: "labeled",
      label: { name: SCOUT_SUPPORT_LABEL },
    };
    expect(opening(labelEvent)).toEqual(result);
    expect(
      opening({ ...labelEvent, label: { name: "another label" } }),
    ).toBeNull();
  });

  test("routes follow-ups to the same case and keys events by comment ID", () => {
    const result = commenting(commented);
    expect(result).toMatchObject({
      requesterId: "github:user:219090",
      requester: "visitor",
      author: "reader",
      eventId: "github:shepherdjerred/monorepo:752:comment:39623",
      conversationId: "https://github.com/shepherdjerred/monorepo/issues/752",
      body: comment.body,
    });
    expect(commenting(commented)).toEqual(result);
    expect(
      commenting({ ...commented, comment: { ...comment, id: 39_624 } })
        ?.eventId,
    ).not.toBe(result?.eventId);
  });

  test.each([
    { ...opened, repository: { ...repository, private: true } },
    { ...opened, repository: { ...repository, visibility: "internal" } },
    { ...opened, repository: { ...repository, full_name: "fork/monorepo" } },
    { ...opened, issue: { ...issue, labels: [] } },
    { ...opened, issue: { ...issue, author_association: "MEMBER" } },
    { ...opened, issue: { ...issue, user: { ...visitor, type: "Bot" } } },
    { ...opened, action: "edited" },
  ])("drops an ineligible opening", (payload) => {
    expect(opening(payload)).toBeNull();
  });

  test.each([
    { ...commented, issue: { ...issue, pull_request: {} } },
    { ...commented, issue: { ...issue, author_association: "OWNER" } },
    {
      ...commented,
      comment: { ...comment, author_association: "COLLABORATOR" },
    },
    {
      ...commented,
      comment: { ...comment, user: { ...visitor, login: "ShepherdJerred" } },
    },
    {
      ...commented,
      comment: { ...comment, user: { ...visitor, type: "Bot" } },
    },
    { ...commented, action: "edited" },
  ])("drops an ineligible comment", (payload) => {
    expect(commenting(payload)).toBeNull();
  });

  test("keeps a link to the original for large reports and uses the title when the body is empty", () => {
    expect(opening({ ...opened, issue: { ...issue, body: null } })?.body).toBe(
      issue.title,
    );
    const record = opening({
      ...opened,
      issue: { ...issue, body: "📝".repeat(9000) },
    });
    expect(record?.body).toHaveLength(8000);
    expect(record?.body).toContain(record?.conversationId);
  });
});
