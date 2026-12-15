export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;
