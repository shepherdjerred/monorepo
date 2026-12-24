import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress } from "node:zlib";
import { Encrypter } from "age-encryption";

/**
 * Compress a snapshot with zstd and encrypt it to an age recipient, a public
 * key: this process can write snapshots but never read one back. The plaintext
 * is read once, in chunks; only ciphertext is held in memory.
 */
export async function encryptSnapshot(
  file: string,
  recipient: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const compress = createZstdCompress();

  const encrypt = async (): Promise<Uint8Array> => {
    const encrypted = await encrypter.encrypt(Readable.toWeb(compress));
    return await new Response(encrypted).bytes();
  };
  const [bytes] = await Promise.all([
    encrypt(),
    pipeline(Bun.file(file).stream(), compress, { signal }),
  ]);
  return bytes;
}
