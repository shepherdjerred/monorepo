import { z } from "zod";

const ReleaseProfileSchema = z
  .strictObject({
    schema: z.literal(1),
    channel: z.enum(["stable", "preview"]),
    manifest_url: z.string(),
    public_keys: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
    publisher: z.string().min(1).nullable(),
  })
  .refine(
    (profile) =>
      profile.manifest_url ===
      `https://glitter-boys.com/launcher/${profile.channel}.json`,
  );

export type ReleaseProfile = z.infer<typeof ReleaseProfileSchema>;

export function parseProfile(value: unknown): ReleaseProfile {
  const parsed = ReleaseProfileSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid release profile");
  const profile = parsed.data;
  if (
    (profile.publisher === null) !== (profile.public_keys.length === 0) ||
    (profile.channel === "stable" && profile.publisher === null)
  )
    throw new Error("A signed channel requires both publisher and public keys");
  return profile;
}

export async function readProfile(root: string): Promise<ReleaseProfile> {
  return parseProfile(await Bun.file(`${root}/release-profile.json`).json());
}
