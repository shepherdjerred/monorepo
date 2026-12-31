import path from "node:path";
import { z } from "zod";

const Port = z.coerce.number().int().min(1).max(65_535);
/** Credentials and addresses from the environment. Behavior belongs in flags. */
export const Bootstrap = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: Port.default(7424),
  STORM_ACCOUNT_INTERNAL_PORT: Port.default(7425),
  STORM_ACCOUNT_METRICS_PORT: Port.default(9464),
  STORM_ACCOUNT_PUBLIC_ORIGIN: z.url().refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.origin === value
    );
  }),
  STORM_ACCOUNT_DATABASE_PATH: z
    .string()
    .min(1)
    .default("/var/lib/storm-account/account.sqlite"),
  // A compiled executable has no directory of its own, so the image sets this.
  STORM_ACCOUNT_CLIENT_ROOT: z
    .string()
    .min(1)
    .default(path.resolve(import.meta.dir, "../client")),
  STORM_ACCOUNT_LOGIN_HMAC_KEY: z.string().regex(/^[\w-]{43}$/u),
  STORM_ACCOUNT_INTERNAL_TOKEN: z.string().regex(/^\S{32,}$/u),
  // Absent until the deployment supplies it. The flag stays off until then.
  STORM_ACCOUNT_DISCORD_CLIENT_SECRET: z.string().min(1).optional(),
  FEATURE_FLAGS_MODE: z.enum(["disabled", "flags"]).default("disabled"),
});

/** For a command that needs only the database, not the credentials. */
export function databasePath(): string {
  return Bootstrap.shape.STORM_ACCOUNT_DATABASE_PATH.parse(
    Bun.env["STORM_ACCOUNT_DATABASE_PATH"],
  );
}
