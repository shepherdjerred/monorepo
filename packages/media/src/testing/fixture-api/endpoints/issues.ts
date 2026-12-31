import type { RequesterCase } from "@shepherdjerred/ops-model/support/contract.ts";
import { MediaSupportHistorySchema } from "#shared/issues/contract.ts";
import {
  endpoint,
  type FixtureEndpoint,
} from "#testing/fixture-api/endpoint.ts";

const ownerReport: RequesterCase = {
  id: "SUP-23",
  title: "Subtitles · Example Feature",
  state: "needs-reply",
  createdAt: "2026-12-29T21:00:00.000Z",
  updatedAt: "2026-12-30T18:00:00.000Z",
  messages: [
    {
      id: "report-1",
      kind: "inbound",
      body: "Captions run two seconds ahead of the dialogue.",
      author: "Robin",
      createdAt: "2026-12-29T21:00:00.000Z",
    },
    {
      id: "report-2",
      kind: "reply",
      body: "We are checking the subtitle track.",
      author: "Support",
      createdAt: "2026-12-30T18:00:00.000Z",
    },
  ],
};

export const ISSUE_ENDPOINTS: readonly FixtureEndpoint[] = [
  endpoint({
    path: "/support/cases",
    schema: MediaSupportHistorySchema,
    respond: (request) => ({
      items: request.persona === "owner" ? [ownerReport] : [],
    }),
    samples: ["/support/cases"],
  }),
];
