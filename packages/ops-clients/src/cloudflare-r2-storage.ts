import { R2_STORAGE_QUERY, R2GraphqlSchema } from "./cloudflare-schemas.ts";
import { postGraphql } from "./graphql.ts";
import { bearer, type Fetch } from "./http.ts";

export async function fetchR2StorageMetrics(
  fetch: Fetch,
  url: string,
  apiToken: string,
  accountId: string,
): Promise<Map<string, { payloadBytes: number; objectCount: number }> | null> {
  try {
    const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const data = await postGraphql(
      fetch,
      {
        upstream: "cloudflare",
        url,
        headers: bearer(apiToken),
        query: R2_STORAGE_QUERY,
        variables: { accountTag: accountId, since },
      },
      R2GraphqlSchema,
    );
    const groups = data.viewer?.accounts[0]?.r2StorageAdaptiveGroups;
    if (groups === undefined) {
      return null;
    }
    const metrics = new Map<
      string,
      { payloadBytes: number; objectCount: number }
    >();
    for (const group of groups) {
      const bytes =
        (group.max.payloadSize ?? 0) + (group.max.metadataSize ?? 0);
      const objects = group.max.objectCount ?? 0;
      const prev = metrics.get(group.dimensions.bucketName);
      if (prev === undefined || bytes >= prev.payloadBytes) {
        metrics.set(group.dimensions.bucketName, {
          payloadBytes: bytes,
          objectCount: objects,
        });
      }
    }
    return metrics;
  } catch {
    return null;
  }
}
