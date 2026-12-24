import { z } from "zod";
import {
  endpoint,
  IntegrationError,
  json,
  request,
  type FetchTransport,
} from "#integrations/http.ts";

const Key = z.coerce.number().int().positive();
const ResultSchema = z.object({ code: z.number() });
const ADD = 0;

/** Maintainerr deletes old titles for everyone; an exclusion spares one. */
export class MaintainerrClient {
  constructor(
    private readonly baseUrl: string,
    private readonly transport: FetchTransport = fetch,
  ) {}

  async exclude(plexRatingKey: string) {
    const mediaId = Key.parse(plexRatingKey);
    await this.write("rules/exclusion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaId, action: ADD }),
    });
  }

  /** Lifts every exclusion on the title, so only for one Media added itself. */
  async include(plexRatingKey: string) {
    const mediaId = String(Key.parse(plexRatingKey));
    await this.write(`rules/exclusions/${mediaId}`, { method: "DELETE" });
  }

  private async write(path: string, init: RequestInit) {
    const response = await request(
      this.transport,
      "maintainerr",
      endpoint(this.baseUrl, `api/${path}`),
      { ...init, mutation: true },
    );
    // Maintainerr answers 200 for its own failures and says so in the body.
    const result = ResultSchema.safeParse(await json(response, "maintainerr"));
    if (!result.success)
      throw new IntegrationError("maintainerr", "invalid-response");
    if (result.data.code !== 1)
      throw new IntegrationError("maintainerr", "outcome-unknown");
  }
}
