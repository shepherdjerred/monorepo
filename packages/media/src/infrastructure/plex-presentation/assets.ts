import type { Database } from "#infrastructure/database.ts";

export type AssetKey = {
  serverMachineId: string;
  sectionId: string;
  ratingKey: string;
};
export type Asset = AssetKey & {
  guid: string;
  original: Uint8Array<ArrayBuffer>;
  originalHash: string;
  appliedHash: string | null;
  pendingHash: string | null;
  version: number;
};

export type AssetStore = {
  read: (key: AssetKey) => Promise<Asset | null>;
  reserve: (asset: Asset, pendingHash: string) => Promise<Asset>;
  confirm: (asset: Asset, appliedHash: string) => Promise<void>;
};

function where(asset: Asset) {
  const { serverMachineId, sectionId, ratingKey, guid, version } = asset;
  return {
    serverMachineId_sectionId_ratingKey: {
      serverMachineId,
      sectionId,
      ratingKey,
    },
    guid,
    version,
  };
}

/** Persist immutable original bytes before upload. CAS prevents two reconciliations
 * from claiming a thumbnail after either has observed an older revision. */
export function assetStore(db: Database): AssetStore {
  const table = db.plexPresentationAsset;
  return {
    read: (key) =>
      table.findUnique({ where: { serverMachineId_sectionId_ratingKey: key } }),
    reserve(asset, pendingHash) {
      if (asset.version === 0)
        return table.create({ data: { ...asset, pendingHash, version: 1 } });
      return table.update({
        where: where(asset),
        data: { pendingHash, version: { increment: 1 } },
      });
    },
    async confirm(asset, appliedHash) {
      await table.update({
        where: { ...where(asset), pendingHash: appliedHash },
        data: { pendingHash: null, appliedHash, version: { increment: 1 } },
      });
    },
  };
}
