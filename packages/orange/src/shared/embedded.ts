export const EMBEDDED_DATA_ID = "orange-data";

/** A tRPC query that the server answered inside the page's HTML. */
export type EmbeddedQuery = {
  readonly path: string;
  readonly input: Readonly<Record<string, string | number>>;
  readonly data: unknown;
};

/** Full embedded payload written into `#orange-data` for SSR hydration. */
export type EmbeddedPayload = {
  readonly renderedAt: number;
  readonly timeZone?: string | undefined;
  readonly queries: readonly EmbeddedQuery[];
};
