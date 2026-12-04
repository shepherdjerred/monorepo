import {
  Encrypter,
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { describe, expect, test } from "vitest";
import {
  createOpener,
  createResealer,
  createSealer,
  isHybridOnly,
  parseIdentities,
  stanzaTypes,
} from "#lib/brim/sync/crypto.ts";
import { SyncSetupError } from "#lib/brim/sync/errors.ts";
import { createMemoryObjectStore } from "#lib/brim/sync/object-store.ts";
import { reencryptArchive } from "#lib/brim/sync/reencrypt.ts";

const PLAINTEXT = new TextEncoder().encode('{"session":"a"}\n'.repeat(50));

async function hybridKeys() {
  const identity = await generateHybridIdentity();
  return { identity, recipient: await identityToRecipient(identity) };
}

/** An object as `brim sync` wrote it before the hybrid recipient existed. */
async function legacySealed(
  legacyIdentity: string,
  plaintext = PLAINTEXT,
): Promise<Uint8Array> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(await identityToRecipient(legacyIdentity));
  return encrypter.encrypt(Bun.zstdCompressSync(plaintext));
}

describe("hybrid post-quantum archive encryption", () => {
  test("seals to a hybrid stanza and opens with the hybrid identity", async () => {
    const { identity, recipient } = await hybridKeys();
    const sealed = await createSealer(recipient)(PLAINTEXT);
    expect(stanzaTypes(sealed)).toEqual(["mlkem768x25519"]);
    expect(isHybridOnly(sealed)).toBe(true);
    expect(await createOpener(identity)(sealed)).toEqual(PLAINTEXT);
  });

  test("refuses an X25519 or malformed recipient for new objects", async () => {
    const x25519 = await identityToRecipient(await generateX25519Identity());
    expect(() => createSealer(x25519)).toThrow(SyncSetupError);
    expect(() => createSealer(x25519)).toThrow(/age1pq1/);
    expect(() => createSealer(`age1pq1${"q".repeat(40)}`)).toThrow(
      /not a valid age hybrid/,
    );
  });

  test("a legacy identity alone cannot open a hybrid object", async () => {
    const { recipient } = await hybridKeys();
    const sealed = await createSealer(recipient)(PLAINTEXT);
    const legacy = await generateX25519Identity();
    await expect(createOpener(legacy)(sealed)).rejects.toThrow();
  });

  test("opens legacy X25519 and hybrid objects with the combined identity file", async () => {
    const legacy = await generateX25519Identity();
    const { identity, recipient } = await hybridKeys();
    const opener = createOpener(`${legacy}\n${identity}\n`);
    const old = await legacySealed(legacy);
    expect(stanzaTypes(old)).toEqual(["X25519"]);
    expect(isHybridOnly(old)).toBe(false);
    expect(await opener(old)).toEqual(PLAINTEXT);
    expect(await opener(await createSealer(recipient)(PLAINTEXT))).toEqual(
      PLAINTEXT,
    );
  });

  test("parses identity files, skipping comments and rejecting junk", async () => {
    const legacy = await generateX25519Identity();
    const { identity } = await hybridKeys();
    expect(parseIdentities(`# keys\n\n${legacy}\n${identity}\n`)).toEqual({
      hybrid: [identity],
      legacy: [legacy],
    });
    expect(() => parseIdentities("not-an-identity")).toThrow(SyncSetupError);
    expect(() => parseIdentities("\n# only a comment\n")).toThrow(
      /at least one/,
    );
  });
});

describe("brim sync reencrypt", () => {
  const MANIFEST = "v1/machines/a/manifest.age";
  const SEGMENT = "v1/machines/a/f/00/0/0000000000000000.zst.age";
  const CAPTURE = "captures/v1/b/manifest.age";

  async function seeded() {
    const legacy = await generateX25519Identity();
    const { identity, recipient } = await hybridKeys();
    const store = createMemoryObjectStore();
    const other = new TextEncoder().encode("segment body");
    await store.put(MANIFEST, await legacySealed(legacy));
    await store.put(SEGMENT, await legacySealed(legacy, other));
    await store.put(CAPTURE, await createSealer(recipient)(other));
    return {
      store,
      legacy,
      identity,
      recipient,
      other,
      identityText: `${legacy}\n${identity}`,
    };
  }

  test("a dry run counts legacy and hybrid objects and writes nothing", async () => {
    const { store } = await seeded();
    const before = new Map(store.objects);
    const report = await reencryptArchive({
      store,
      reseal: null,
      dryRun: true,
    });
    expect(report).toMatchObject({
      dryRun: true,
      scanned: 3,
      alreadyHybrid: 1,
      reencrypted: 2,
      stanzaCensus: { X25519: 2, mlkem768x25519: 1 },
      errors: [],
    });
    expect(store.objects).toEqual(before);
  });

  test("rewrites X25519 objects to hybrid, keeps content, and is idempotent", async () => {
    const { store, identityText, recipient, identity, other } = await seeded();
    const hybridOnly = createOpener(identity);
    const report = await reencryptArchive({
      store,
      reseal: createResealer(identityText, recipient),
      dryRun: false,
    });
    expect(report).toMatchObject({
      scanned: 3,
      alreadyHybrid: 1,
      reencrypted: 2,
      errors: [],
      changedConcurrently: [],
    });
    for (const sealed of store.objects.values()) {
      expect(stanzaTypes(sealed)).toEqual(["mlkem768x25519"]);
    }
    // The hybrid identity alone now reads every migrated object.
    expect(await hybridOnly(store.objects.get(MANIFEST)!)).toEqual(PLAINTEXT);
    expect(await hybridOnly(store.objects.get(SEGMENT)!)).toEqual(other);

    const again = await reencryptArchive({
      store,
      reseal: createResealer(identityText, recipient),
      dryRun: false,
    });
    expect(again).toMatchObject({
      scanned: 3,
      alreadyHybrid: 3,
      reencrypted: 0,
      stanzaCensus: { mlkem768x25519: 3 },
    });
  });

  test("reports an object it cannot open and leaves it untouched", async () => {
    const { store, identityText, recipient } = await seeded();
    const foreign = await legacySealed(await generateX25519Identity());
    await store.put("v1/machines/c/manifest.age", foreign);
    const report = await reencryptArchive({
      store,
      reseal: createResealer(identityText, recipient),
      dryRun: false,
    });
    expect(report.errors.map((error) => error.key)).toEqual([
      "v1/machines/c/manifest.age",
    ]);
    expect(store.objects.get("v1/machines/c/manifest.age")).toEqual(foreign);
    expect(report.reencrypted).toBe(2);
  });

  test("skips an object its owner rewrote mid-migration", async () => {
    const { store, identityText, recipient } = await seeded();
    const original = store.get.bind(store);
    let reads = 0;
    store.get = async (key) => {
      const body = await original(key);
      if (key === MANIFEST) {
        reads += 1;
        if (reads === 1) {
          // The owner's push lands after our read, before our write.
          await store.put(MANIFEST, new TextEncoder().encode("newer"));
        }
      }
      return body;
    };
    const report = await reencryptArchive({
      store,
      reseal: createResealer(identityText, recipient),
      dryRun: false,
      concurrency: 1,
    });
    expect(report.changedConcurrently).toEqual([MANIFEST]);
    expect(new TextDecoder().decode(store.objects.get(MANIFEST))).toBe("newer");
  });

  test("refuses to run without a hybrid identity to verify against", async () => {
    const legacy = await generateX25519Identity();
    const { recipient } = await hybridKeys();
    expect(() => createResealer(legacy, recipient)).toThrow(/hybrid identity/);
  });
});
