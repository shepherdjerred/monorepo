import storage from "#delivery-storage-policy";

// SeaweedFS 4.58 uses util.IsEqualOrUnder on the source directory in both
// filer_sync.go (events) and filer_backup.go (initial snapshot).
export const DELIVERY_SITE_DIRECTORY = `/buckets/${storage.archiveBucket}/sites`;

/** Read the running writer's scope, including during a rollback to whole buckets only. */
export function parseBackupPolicy(args: readonly string[]) {
  const filters = args.filter((arg) => arg.startsWith("-filerExcludePaths="));
  const filter = filters.at(0);
  if (
    filter === undefined ||
    filters.length !== 1 ||
    args.filter((arg) => arg.startsWith("-filerPath=")).join(",") !==
      "-filerPath=/buckets" ||
    args.some((arg) => arg.startsWith("-filerExclude") && arg !== filter)
  ) {
    throw new Error("Could not determine the live filer backup scope");
  }
  const buckets = new Set<string>();
  let excludeSites = false;
  for (const item of filter.slice("-filerExcludePaths=".length).split(",")) {
    if (item === DELIVERY_SITE_DIRECTORY) {
      excludeSites = true;
    } else if (
      /^\/buckets\/[a-z0-9.-]+$/u.test(item) &&
      item !== `/buckets/${storage.archiveBucket}`
    ) {
      buckets.add(item.slice("/buckets/".length));
    } else {
      throw new Error("Unexpected filer backup exclusion");
    }
  }
  return {
    excludes(bucket: string, key?: string) {
      return (
        buckets.has(bucket) ||
        (excludeSites &&
          bucket === storage.archiveBucket &&
          key?.startsWith("sites/") === true)
      );
    },
  };
}
