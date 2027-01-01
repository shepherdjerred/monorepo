export type IrisBuildInfo = {
  readonly version: string;
  readonly commit: string;
  readonly builtAt: string;
};

declare const IRIS_BUILD_VERSION_DEFINE: string | undefined;
declare const IRIS_BUILD_COMMIT_DEFINE: string | undefined;
declare const IRIS_BUILD_TIME_DEFINE: string | undefined;

function readDefined(getter: () => string | undefined): string | undefined {
  try {
    const val = getter();
    return typeof val === "string" && val.trim() !== ""
      ? val.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export function getIrisBuildInfo(): IrisBuildInfo {
  const version =
    readDefined(() => IRIS_BUILD_VERSION_DEFINE) ??
    Bun.env["IRIS_BUILD_VERSION"]?.trim() ??
    "dev";
  const commit =
    readDefined(() => IRIS_BUILD_COMMIT_DEFINE) ??
    Bun.env["IRIS_BUILD_COMMIT"]?.trim() ??
    "local";
  const builtAt =
    readDefined(() => IRIS_BUILD_TIME_DEFINE) ??
    Bun.env["IRIS_BUILD_TIME"]?.trim() ??
    "";
  return { version, commit, builtAt };
}
