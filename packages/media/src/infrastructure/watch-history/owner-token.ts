import { z } from "zod";
import type { CredentialCipher } from "#application/security.ts";
import type { Database } from "#infrastructure/database.ts";

const StoredPlexTokenSchema = z.object({ token: z.string() });

/** Lazily decrypts the owner's Plex account token for Plex Discover GUID resolution. */
export function createOwnerPlexTokenProvider(
  database: Database,
  cipher: CredentialCipher,
): () => Promise<string | null> {
  return async () => {
    const owner = await database.mediaUser.findFirst({
      where: { role: "owner" },
      select: { id: true, plexAccountId: true },
    });
    if (owner === null) return null;
    const cred = await database.credential.findFirst({
      where: { userId: owner.id, kind: "plex" },
      select: { ciphertext: true },
    });
    if (cred === null) return null;
    const parsed = StoredPlexTokenSchema.safeParse(
      JSON.parse(
        cipher.decrypt(cred.ciphertext, `plex:${owner.plexAccountId}`),
      ),
    );
    return parsed.success ? parsed.data.token : null;
  };
}
