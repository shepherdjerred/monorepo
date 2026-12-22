export type DefaultArgument = {
  readonly args: readonly string[];
  readonly overrideFlags: readonly string[];
  readonly overrideEnvironment?: readonly string[] | undefined;
  readonly skipWhenFirstArgumentIs?: readonly string[] | undefined;
  readonly whenEnvironment?:
    | ((env: Record<string, string | undefined>) => boolean)
    | undefined;
  readonly position?: "prepend" | "append" | undefined;
};

export type DefaultEnvironment = {
  readonly name: string;
  readonly value:
    | string
    | ((env: Record<string, string | undefined>) => string);
  readonly overrideFlags?: readonly string[] | undefined;
  readonly overrideEnvironment?: readonly string[] | undefined;
  readonly skipWhenFirstArgumentIs?: readonly string[] | undefined;
  readonly whenArgs?: ((args: readonly string[]) => boolean) | undefined;
  readonly whenEnvironment?:
    | ((env: Record<string, string | undefined>) => boolean)
    | undefined;
};

/** Expose a brokered credential to the vendor CLI under its own spelling. */
export type CredentialEnvironment = {
  /** The variable the vendor binary reads. */
  readonly name: string;
  /** The registered credential that supplies it. */
  readonly from: string;
};

export type PassthroughSpec = {
  readonly executable: string;
  readonly prefixArgs?: readonly string[] | undefined;
  readonly defaultArgs?: readonly DefaultArgument[] | undefined;
  readonly defaultEnvironment?: readonly DefaultEnvironment[] | undefined;
  readonly credentialEnvironment?: readonly CredentialEnvironment[] | undefined;
};
