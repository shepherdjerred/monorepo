import { z } from "zod";
import { versionParts } from "./release-manifest.ts";

const PublicationShapeSchema = z.strictObject({
  schema: z.literal(1),
  release: z.record(z.string(), z.unknown()).nullable(),
});
const PublicReleaseShapeSchema = z.strictObject({
  version: z.string(),
  expires: z.number().int().positive().max(8_640_000_000_000),
  installer: z.record(z.string(), z.unknown()),
});
const InstallerSchema = z.strictObject({
  url: z.string(),
  bytes: z
    .number()
    .int()
    .positive()
    .max(128 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export type PublicRelease = {
  version: string;
  expires: number;
  installer: z.infer<typeof InstallerSchema>;
};
export type PublicationRecord = {
  schema: 1;
  release: PublicRelease | null;
};

/** Publication data, written only after public artifact and manifest readback. */
export function parsePublicationRecord(raw: unknown): PublicationRecord {
  const record = PublicationShapeSchema.safeParse(raw);
  if (!record.success) throw new Error("Invalid launcher publication record");
  if (record.data.release === null) return { schema: 1, release: null };
  const release = PublicReleaseShapeSchema.safeParse(record.data.release);
  if (!release.success) throw new Error("Invalid public launcher release");
  const { version, expires } = release.data;
  versionParts(version);
  const installer = InstallerSchema.safeParse(release.data.installer);
  if (
    !installer.success ||
    installer.data.url !==
      `https://glitter-boys.com/launcher/releases/${version}/glitter-boys_${version}_x64-setup.exe`
  )
    throw new Error("Invalid public launcher installer");
  return {
    schema: 1,
    release: { version, expires, installer: installer.data },
  };
}
