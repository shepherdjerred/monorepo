/** Quotes text for a POSIX shell. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * The gateway records a path after decoding it, so what its caller sent as
 * `%3F` is now a `?`. A `/` that was encoded cannot be told from a real one.
 */
function encodePath(endpoint: string): string {
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  return encodeURI(path).replaceAll("?", "%3F").replaceAll("#", "%23");
}

/**
 * The archived request as a command. The archive is redacted, so the address
 * and key stay as variables for the reader to set. Everything else came from
 * the caller and is quoted, so that pasting the command runs only curl.
 */
export function buildCurl(options: {
  readonly endpoint: string;
  readonly body: unknown;
}): string {
  // Fish reads `\\` inside single quotes as one backslash; JSON has a synonym.
  const body = JSON.stringify(options.body).replaceAll(
    String.raw`\\`,
    String.raw`\u005c`,
  );
  return [
    `curl --path-as-is "$LLM_GATEWAY_URL"${shellQuote(encodePath(options.endpoint))}`,
    `  -H "authorization: Bearer $LLM_GATEWAY_KEY"`,
    `  -H 'content-type: application/json'`,
    `  --data-raw ${shellQuote(body)}`,
  ].join(" \\\n");
}
