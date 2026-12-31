import { z } from "zod";

export type IrisBackupEnvironment = Readonly<
  Record<string, string | undefined>
>;

const EnvironmentSchema = z.object({
  IRIS_BACKUP_URL: z.url(),
  IRIS_BACKUP_TOKEN: z.string().min(1),
  IRIS_BACKUP_S3_BUCKET: z.string().min(1),
});

/** Where the Iris host serves its backup, and where the worker stores it. */
export function irisBackupConfig(environment: IrisBackupEnvironment = Bun.env) {
  const parsed = EnvironmentSchema.parse(environment);
  return {
    url: parsed.IRIS_BACKUP_URL,
    token: parsed.IRIS_BACKUP_TOKEN,
    storeEnvironment: {
      ...environment,
      GIT_BACKUP_S3_BUCKET: parsed.IRIS_BACKUP_S3_BUCKET,
    },
  };
}
