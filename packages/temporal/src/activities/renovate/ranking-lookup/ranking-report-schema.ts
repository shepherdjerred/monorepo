import { z } from "zod";

const UpdateSchema = z.object({
  branchName: z.string().optional(),
  updateType: z.string().optional(),
  newValue: z.string().nullish(),
  newVersion: z.string().nullish(),
  newDigest: z.string().nullish(),
  currentVersion: z.string().nullish(),
  releaseTimestamp: z.string().nullish(),
  pendingChecks: z.boolean().optional(),
  pendingVersions: z.array(z.string()).optional(),
  isBreaking: z.boolean().optional(),
  isLockfileUpdate: z.boolean().optional(),
  newName: z.string().nullish(),
  sourceLookupFailed: z.literal(true).optional(),
});

const DependencySchema = z.object({
  depName: z.string().optional(),
  packageName: z.string().optional(),
  datasource: z.string().optional(),
  depType: z.string().optional(),
  currentValue: z.string().nullish(),
  currentVersion: z.string().nullish(),
  lockedVersion: z.string().nullish(),
  fixedVersion: z.string().nullish(),
  currentDigest: z.string().nullish(),
  sourceUrl: z.string().nullish(),
  changelogUrl: z.string().nullish(),
  registryUrls: z.array(z.string()).optional(),
  versioning: z.string().optional(),
  deprecationMessage: z.string().nullish(),
  replacementName: z.string().nullish(),
  skipReason: z.string().optional(),
  lookupFailed: z.boolean().optional(),
  warnings: z.array(z.unknown()).optional(),
  updates: z.array(UpdateSchema).optional(),
});

export const RepositoryReportSchema = z.object({
  packageFiles: z.record(
    z.string(),
    z.array(
      z.object({
        packageFile: z.string().min(1),
        lockFiles: z.array(z.string()).optional(),
        deps: z.array(DependencySchema),
      }),
    ),
  ),
  problems: z.array(z.unknown()).optional(),
});

export const ReportSchema = z.object({
  repositories: z.record(z.string(), RepositoryReportSchema),
  problems: z.array(z.unknown()).optional(),
});

export type Dependency = z.infer<typeof DependencySchema>;
export type RenovateSourceLookup = {
  readonly manager: string;
  readonly filePath: string;
  readonly replaces?: string;
  readonly dependency: Dependency;
};
export type LookupUpdate = z.infer<typeof UpdateSchema>;
