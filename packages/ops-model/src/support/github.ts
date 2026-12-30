export const SCOUT_SUPPORT_REPOSITORY_NAME = "monorepo";
export const SCOUT_SUPPORT_REPOSITORY = `shepherdjerred/${SCOUT_SUPPORT_REPOSITORY_NAME}`;
export const SCOUT_SUPPORT_LABEL = "scout-support";
const scoutIssueBaseUrl = `https://github.com/${SCOUT_SUPPORT_REPOSITORY}/issues/`;

export function scoutIssueUrl(number: number): string {
  return scoutIssueBaseUrl + String(number);
}

export function scoutIssueNumber(conversationId: string): number | null {
  if (!conversationId.startsWith(scoutIssueBaseUrl)) return null;
  const number = Number(conversationId.slice(scoutIssueBaseUrl.length));
  return Number.isSafeInteger(number) &&
    number > 0 &&
    scoutIssueUrl(number) === conversationId
    ? number
    : null;
}

const externalAssociations = new Set([
  "CONTRIBUTOR",
  "FIRST_TIMER",
  "FIRST_TIME_CONTRIBUTOR",
  "NONE",
]);

export function isExternalGitHubUser(
  user: { readonly login: string; readonly type: string },
  association: string,
): boolean {
  return (
    user.type === "User" &&
    user.login.toLowerCase() !== "shepherdjerred" &&
    externalAssociations.has(association)
  );
}
