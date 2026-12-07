/** An npm package one catalog channel environment releases. */
export type NpmChannelPackage = {
  readonly serviceId: string;
  /** The npm package name, as the channel recipe names it. */
  readonly name: string;
  readonly directory: string;
  readonly component: string;
};

export const NPM_CHANNEL_PACKAGES: readonly NpmChannelPackage[] = [
  {
    serviceId: "webring",
    name: "webring",
    directory: "packages/webring",
    component: "archive:webring-package",
  },
];
