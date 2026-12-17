import {
  applySnapshotToLedger,
  ledgerObjectKey,
  MemberLedgerSchema,
  type LedgerSnapshotInput,
  type MemberLedger,
} from "#shared/discord-archive/analytics/member-ledger.ts";
import {
  getObjectBytes,
  objectEtag,
  putMutableJson,
  type CorpusStore,
} from "#activities/discord-archive/discord-archive-store.ts";

/**
 * Applies a snapshot's member list to the guild's mutable member ledger and
 * returns the resulting ledger.
 *
 * The ledger is written with a compare-and-swap on its ETag (the same way
 * `snapshots/latest.json` is), so a concurrent publisher fails the write
 * instead of overwriting. Re-applying the snapshot the ledger already reflects
 * writes nothing, which makes an activity retry idempotent; an older snapshot
 * is refused by `applySnapshotToLedger`.
 */
export async function updateMemberLedger(
  store: CorpusStore,
  input: LedgerSnapshotInput,
): Promise<MemberLedger> {
  const key = ledgerObjectKey(input.guildId);
  // The ETag is read before the body: if the object moves in between, the
  // conditional write below fails rather than clobbering the newer ledger.
  const etag = await objectEtag(store, key);
  let current: MemberLedger | undefined;
  if (etag !== undefined) {
    const bytes = await getObjectBytes(store, key);
    if (bytes === undefined) {
      throw new Error(`member ledger ${key} disappeared after its ETag read`);
    }
    current = MemberLedgerSchema.parse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
  }
  const { ledger, changed } = applySnapshotToLedger(current, input);
  if (changed) {
    await putMutableJson(store, key, ledger, etag);
  }
  return ledger;
}
