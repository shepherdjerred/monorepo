export type LinkFailure = { link: string; message: string };

/** Each link answers for itself, so one failure never hides another. */
export type LinkCheckNetworkActivities = {
  checkMediaNetworkLinks: () => Promise<LinkFailure[]>;
};
export type LinkCheckFileActivities = {
  checkMediaLibraryWritable: () => Promise<LinkFailure[]>;
};
