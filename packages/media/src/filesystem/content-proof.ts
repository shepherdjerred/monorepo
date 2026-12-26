import { link, lstat, rename } from "node:fs/promises";
import nodePath from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { exists, unlinkRegular } from "./operations-io.ts";
import { FileOperationConflict } from "./operations-types.ts";
import {
  hashStableFile,
  requireFileIdentity,
  type VerifiedFileProof,
} from "./verification.ts";

type LocalMeasurement = {
  proof: VerifiedFileProof;
  ancestors: ReturnType<ContentProof["reviewAncestors"]>;
};

const EnoentErrorSchema = z.object({ code: z.literal("ENOENT") });

/**
 * Every use also compares the file's identity, size and change times. This only
 * bounds an abandoned import, so it must outlast reading a whole season pack.
 */
const PROOF_LIFETIME_MS = 3_600_000;

/** Process-local evidence, including absence. Never serialize this capability into a journal. */
export class ContentProof {
  private readonly files = new Map<string, VerifiedFileProof | null>();
  private readonly parents = new Map<string, { dev: bigint; ino: bigint }>();
  private sealedAt: number | null = null;
  private measurementGuard: (() => void) | undefined;

  async capture(
    path: string,
    checkpoint: () => Promise<void>,
    measure?: () => Promise<LocalMeasurement | null>,
  ): Promise<void> {
    await this.captureWith(path, () =>
      this.captureFile(path, checkpoint, measure),
    );
  }

  /** Import a locally measured checksum while rechecking its native file identity. */
  async captureVerified(
    proof: VerifiedFileProof,
    parents: ReturnType<ContentProof["reviewAncestors"]>,
  ): Promise<void> {
    await this.captureWith(proof.target, () =>
      this.checkMeasurement(proof.target, { proof, ancestors: parents }),
    );
  }

  private async checkMeasurement(
    path: string,
    measured: LocalMeasurement | null,
  ) {
    if (
      measured === null ||
      !isDeepStrictEqual(this.reviewAncestors(path), measured.ancestors)
    )
      throw new FileOperationConflict("Measured media path changed");
    await requireFileIdentity(path, measured.proof);
    return measured.proof;
  }

  private async captureWith(
    path: string,
    measure: () => Promise<VerifiedFileProof | null>,
  ): Promise<void> {
    if (this.sealedAt !== null)
      throw new FileOperationConflict("Content proof is already sealed");
    if (this.files.has(path)) return;
    for (const parent of ancestors(path)) {
      const info = await lstat(parent, { bigint: true });
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new FileOperationConflict(
          "Media ancestor is not a real directory",
        );
      if (!this.parents.has(parent))
        this.parents.set(parent, { dev: info.dev, ino: info.ino });
    }
    await this.assertParents(path);
    this.files.set(path, await measure());
    await this.assertParents(path);
  }

  private async captureFile(
    path: string,
    checkpoint: () => Promise<void>,
    measure?: () => Promise<LocalMeasurement | null>,
  ) {
    let identity;
    try {
      identity = await lstat(path, { bigint: true });
    } catch (error) {
      if (EnoentErrorSchema.safeParse(error).success) return null;
      throw error;
    }
    const existing = [...this.files.values()].find(
      (file) =>
        file !== null && file.dev === identity.dev && file.ino === identity.ino,
    );
    if (existing === undefined || existing === null)
      return measure === undefined
        ? await hashStableFile(path, checkpoint)
        : await this.checkMeasurement(path, await measure());
    const alias = Object.freeze({
      ...existing,
      target: path,
      libraryPath: path,
    });
    await requireFileIdentity(path, alias);
    return alias;
  }

  seal(): void {
    if (this.sealedAt !== null)
      throw new FileOperationConflict("Content proof cannot be renewed");
    this.sealedAt = performance.now();
  }

  /** Read-only facts before authority. This does not enable filesystem mutations. */
  async reviewCaptured(path: string) {
    if (this.sealedAt !== null)
      throw new FileOperationConflict("Measurement was already sealed");
    const file = await this.assertIdentity(path);
    return { file, ancestors: this.reviewAncestors(path) };
  }

  /** A measured proof retains its original invocation guard after sealing. */
  sealMeasured(assertActive: () => void): void {
    assertActive();
    this.seal();
    this.measurementGuard = assertActive;
  }

  assertActive(): void {
    this.measurementGuard?.();
    if (
      this.sealedAt === null ||
      performance.now() - this.sealedAt > PROOF_LIFETIME_MS
    )
      throw new FileOperationConflict("Content proof is unsealed or expired");
  }

  async digest(path: string): Promise<string | null> {
    const proof = await this.assert(path);
    return proof?.sha256 ?? null;
  }

  /** Process-local identity capability for final PG → path-lock authority checks. */
  async verifiedFile(path: string): Promise<VerifiedFileProof> {
    return await this.require(path);
  }

  /** Audit identity for owner review only. It cannot reconstruct or authorize a content proof. */
  async reviewIdentity(path: string) {
    const proof = await this.require(path);
    return {
      device: proof.dev.toString(),
      inode: proof.ino.toString(),
      mtimeNs: proof.mtimeNs.toString(),
      ctimeNs: proof.ctimeNs.toString(),
      ancestors: this.reviewAncestors(path),
    };
  }

  /** Single-pass observation for publication recording without redundant ancestor re-checks. */
  async observe(path: string) {
    const file = await this.assert(path);
    const parentProofs = this.reviewAncestors(path);
    if (file === null)
      return { state: "absent" as const, ancestors: parentProofs };
    return {
      state: "present" as const,
      file,
      identity: {
        device: file.dev.toString(),
        inode: file.ino.toString(),
        mtimeNs: file.mtimeNs.toString(),
        ctimeNs: file.ctimeNs.toString(),
        ancestors: parentProofs,
      },
    };
  }

  /** Audit only: an absent path is bound to its captured real ancestor identities. */
  async reviewAbsence(path: string) {
    if ((await this.assert(path)) !== null)
      throw new FileOperationConflict("Reviewed absent media path exists");
    return { ancestors: this.reviewAncestors(path) };
  }

  /** Exact captured aliases whose ctime can change with our own link/unlink/rename. */
  async mutationPaths(paths: readonly string[]): Promise<string[]> {
    const identities = new Set<string>();
    for (const path of paths) {
      const proof = await this.assert(path);
      if (proof !== null)
        identities.add(`${String(proof.dev)}:${String(proof.ino)}`);
    }
    const affected = new Set(paths);
    for (const [path, proof] of this.files) {
      if (
        proof !== null &&
        identities.has(`${String(proof.dev)}:${String(proof.ino)}`)
      ) {
        await this.assert(path);
        affected.add(path);
      }
    }
    return [...affected].sort();
  }

  private reviewAncestors(path: string) {
    return ancestors(path).map((parent) => {
      const identity = this.parents.get(parent);
      if (identity === undefined)
        throw new FileOperationConflict(
          "Media ancestor has no captured identity",
        );
      return {
        path: parent,
        device: identity.dev.toString(),
        inode: identity.ino.toString(),
      };
    });
  }

  async link(
    source: string,
    target: string,
    beforeEffect?: () => void,
  ): Promise<void> {
    const proof = await this.require(source);
    if ((await this.assert(target)) !== null)
      throw new FileOperationConflict(
        "Verified link destination already exists",
      );
    this.assertActive();
    beforeEffect?.();
    await link(source, target);
    await this.recordMutation(source, proof);
    const current = await this.require(source);
    this.files.set(target, Object.freeze({ ...current, target }));
    await this.assert(target);
  }

  async rename(
    source: string,
    target: string,
    beforeEffect?: () => void,
  ): Promise<void> {
    const proof = await this.require(source);
    const previous = await this.assert(target);
    this.assertActive();
    beforeEffect?.();
    await rename(source, target);
    this.files.set(source, null);
    this.files.set(target, Object.freeze({ ...proof, target }));
    await this.recordMutation(target, proof);
    if (previous !== null) await this.refreshRemainingAlias(previous);
  }

  async unlink(path: string, beforeEffect?: () => void): Promise<void> {
    const proof = await this.require(path);
    await unlinkRegular(path, () => {
      this.assertActive();
      beforeEffect?.();
    });
    this.files.set(path, null);
    await this.refreshRemainingAlias(proof);
  }

  private async refreshRemainingAlias(proof: VerifiedFileProof): Promise<void> {
    const alias = [...this.files.entries()].find(
      ([, item]) =>
        item !== null && item.dev === proof.dev && item.ino === proof.ino,
    );
    if (alias !== undefined) await this.recordMutation(alias[0], proof);
  }

  private async assert(path: string): Promise<VerifiedFileProof | null> {
    this.assertActive();
    return this.assertIdentity(path);
  }

  private async assertIdentity(
    path: string,
  ): Promise<VerifiedFileProof | null> {
    await this.assertParents(path);
    const proof = this.files.get(path);
    if (proof === undefined)
      throw new FileOperationConflict(
        "Filesystem path has no preverified content proof",
      );
    if (proof === null) {
      if (await exists(path))
        throw new FileOperationConflict(
          "Previously absent media path was created",
        );
    } else await requireFileIdentity(path, proof);
    return proof;
  }

  private async require(path: string): Promise<VerifiedFileProof> {
    const proof = await this.assert(path);
    if (proof === null)
      throw new FileOperationConflict("Verified media file is missing");
    return proof;
  }

  /** Only our known link/unlink/rename may change ctime; content identity must remain exact. */
  private async recordMutation(
    path: string,
    proof: VerifiedFileProof,
  ): Promise<void> {
    await this.assertParents(path);
    const info = await lstat(path, { bigint: true });
    if (
      !info.isFile() ||
      info.dev !== proof.dev ||
      info.ino !== proof.ino ||
      info.size !== BigInt(proof.sizeBytes) ||
      info.mtimeNs !== proof.mtimeNs
    )
      throw new FileOperationConflict(
        "Media content changed during journaled filesystem mutation",
      );
    for (const [name, item] of this.files) {
      if (item !== null && item.dev === proof.dev && item.ino === proof.ino)
        this.files.set(name, Object.freeze({ ...item, ctimeNs: info.ctimeNs }));
    }
  }

  private async assertParents(path: string): Promise<void> {
    await Promise.all(
      ancestors(path).map(async (parent) => {
        const proof = this.parents.get(parent);
        const info = await lstat(parent, { bigint: true });
        if (
          proof === undefined ||
          !info.isDirectory() ||
          info.isSymbolicLink() ||
          info.dev !== proof.dev ||
          info.ino !== proof.ino
        )
          throw new FileOperationConflict(
            "Media ancestor changed after verification",
          );
      }),
    );
  }
}

function ancestors(path: string): string[] {
  const result: string[] = [];
  for (
    let current = nodePath.dirname(path);
    ;
    current = nodePath.dirname(current)
  ) {
    result.push(current);
    if (current === nodePath.dirname(current)) return result;
  }
}
