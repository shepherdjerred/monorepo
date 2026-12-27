export type ModErrorOptions = {
  readonly dsn?: string | null | undefined;
  readonly environment?: string | undefined;
  readonly shared?: ((key: string) => unknown) | undefined;
  readonly fetchImpl?:
    | ((
        url: string,
        init: {
          readonly method: string;
          readonly headers: Readonly<Record<string, string>>;
          readonly body: string;
        },
      ) => Promise<{ readonly ok?: boolean }>)
    | undefined;
};

export function isModSecretKey(key: unknown): boolean;
export function scrubModText(value: unknown): string;
export function parseDsn(
  dsn: unknown,
): { readonly endpoint: string; readonly key: string } | null;
export function buildModEnvelope(
  modName: string,
  operation: string,
  error: unknown,
  options?: ModErrorOptions,
): string;
export function reportModError(
  modName: string,
  operation: string,
  error: unknown,
  options?: ModErrorOptions,
): Promise<boolean>;
export function wrapModAction<T>(
  modName: string,
  operation: string,
  fn: () => Promise<T> | T,
  options?: ModErrorOptions,
): Promise<T>;
