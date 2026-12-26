export const EMBEDDED_DATA_ID = "orange-data";

/** A tRPC query that the server answered inside the page's HTML. */
export type EmbeddedQuery = {
  readonly path: string;
  readonly input: Readonly<Record<string, string | number>>;
  readonly data: unknown;
};
