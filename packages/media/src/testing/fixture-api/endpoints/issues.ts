import {
  MediaIssueDetailSchema,
  MediaIssueListResponseSchema,
} from "#shared/issues/contract.ts";
import {
  endpoint,
  type FixtureEndpoint,
} from "#testing/fixture-api/endpoint.ts";
import {
  ISSUE_IDS,
  issueDetailFixture,
  issueListFixture,
} from "#testing/fixture-api/fixtures/issues.ts";

/** Household & owner issue reporting endpoints. */
export const ISSUE_ENDPOINTS: readonly FixtureEndpoint[] = [
  endpoint({
    path: "/issues",
    schema: MediaIssueListResponseSchema,
    respond: (request) => issueListFixture(request.query, request.persona),
    samples: ["/issues", "/issues?scope=mine", "/issues?state=active"],
  }),
  endpoint({
    path: "/issues/:id",
    schema: MediaIssueDetailSchema,
    respond: (request) =>
      issueDetailFixture(request.param("id"), request.persona),
    samples: [
      `/issues/${ISSUE_IDS.memberSubtitles}`,
      `/issues/${ISSUE_IDS.memberResolvedQuality}`,
    ],
  }),
];
