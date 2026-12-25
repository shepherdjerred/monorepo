import type { PromotionTarget } from "#shared/promotion/model.ts";

export const fixtureConnection = (server: { url: URL }) => ({
  baseUrl: server.url.origin,
  token: "fixture-browser-token",
});

/** What the browser service reports for an action that changed nothing else. */
export const fixtureActionResult = {
  success: true,
  navigated: false,
  openedTabIds: [],
} as const;

/** The scan fields every accessibility snapshot carries. */
export const fixtureScan = {
  idpiNotice: "UNTRUSTED CONTENT",
  untrustedContent: true,
  omittedFrames: 0,
  dialogScoped: false,
} as const;

/** The persistent profile, session and first tab ("page") for access tests. */
export function browserSessionFixtureRoute(
  pathname: string,
  target: PromotionTarget,
): Response | undefined {
  const name = `storm-promotion-${target.account}`;
  if (pathname === "/v1/profiles")
    return Response.json({ name, created: false });
  if (pathname === `/v1/profiles/${name}/start`)
    return Response.json({ id: "session" });
  return pathname === "/v1/tabs/open"
    ? Response.json({ id: "page", httpStatus: 200 })
    : undefined;
}
