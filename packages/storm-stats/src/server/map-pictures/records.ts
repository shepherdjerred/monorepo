import type { Database } from "bun:sqlite";
import { loadSettlements } from "@shepherdjerred/storm-stats/server/queries/towns/settlements.ts";
import {
  MAP_PICTURES_API_PATH,
  type MapPicture,
  type StoredMapPicture,
} from "@shepherdjerred/storm-stats/shared/map-pictures.ts";

/**
 * Overhead pictures drawn by the daily `storm-map-pictures` Temporal job. They
 * live beside the skin PNGs because Stats already owns this volume and its
 * backups, and a full set is a few megabytes.
 */
const TABLE_DDL = `
CREATE TABLE IF NOT EXISTS map_pictures (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  map TEXT NOT NULL,
  name TEXT NOT NULL,
  min_x INTEGER NOT NULL,
  min_z INTEGER NOT NULL,
  max_x INTEGER NOT NULL,
  max_z INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  captured_at TEXT NOT NULL,
  source_digest TEXT NOT NULL,
  coverage REAL NOT NULL,
  content_hash TEXT NOT NULL,
  webp BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_map_pictures_content ON map_pictures(content_hash);
`;

type Row = {
  readonly id: string;
  readonly kind: "world" | "town";
  readonly map: string;
  readonly name: string;
  readonly min_x: number;
  readonly min_z: number;
  readonly max_x: number;
  readonly max_z: number;
  readonly width: number;
  readonly height: number;
  readonly captured_at: string;
  readonly source_digest: string;
  readonly coverage: number;
  readonly content_hash: string;
};

export class MapPictureRecords {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    db.run(TABLE_DDL);
  }

  #rows(): Row[] {
    return this.#db
      .query<Row, []>(
        `SELECT id, kind, map, name, min_x, min_z, max_x, max_z, width, height,
                captured_at, source_digest, coverage, content_hash
         FROM map_pictures ORDER BY kind DESC, id`,
      )
      .all();
  }

  /** Town pictures only for towns the site lists; the job draws every town. */
  listPublic(): MapPicture[] {
    const listed = new Set(
      loadSettlements(this.#db).flatMap(({ summary }) =>
        summary.kind === "town" ? [summary.name] : [],
      ),
    );
    const rows = this.#rows().filter(
      (row) => row.kind === "world" || listed.has(row.name),
    );
    return rows.map((row) => ({
      ...describe(row),
      url: `${MAP_PICTURES_API_PATH}/${row.content_hash}.webp`,
    }));
  }

  listStored(): StoredMapPicture[] {
    return this.#rows().map((row) => ({
      ...describe(row),
      sourceDigest: row.source_digest,
      coverage: row.coverage,
    }));
  }

  image(contentHash: string): Uint8Array | null {
    return (
      this.#db
        .query<{ webp: Uint8Array }, [string]>(
          "SELECT webp FROM map_pictures WHERE content_hash = ? LIMIT 1",
        )
        .get(contentHash)?.webp ?? null
    );
  }

  put(picture: StoredMapPicture, webp: Uint8Array): void {
    const { bounds } = picture;
    this.#db
      .query(
        `INSERT OR REPLACE INTO map_pictures (
          id, kind, map, name, min_x, min_z, max_x, max_z, width, height,
          captured_at, source_digest, coverage, content_hash, webp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        picture.id,
        picture.kind,
        picture.map,
        picture.name,
        bounds.minX,
        bounds.minZ,
        bounds.maxX,
        bounds.maxZ,
        picture.width,
        picture.height,
        picture.capturedAt,
        picture.sourceDigest,
        picture.coverage,
        new Bun.CryptoHasher("sha256").update(webp).digest("hex"),
        webp,
      );
  }

  remove(id: string): void {
    this.#db.query("DELETE FROM map_pictures WHERE id = ?").run(id);
  }
}

function describe(row: Row) {
  return {
    id: row.id,
    kind: row.kind,
    map: row.map,
    name: row.name,
    bounds: {
      minX: row.min_x,
      minZ: row.min_z,
      maxX: row.max_x,
      maxZ: row.max_z,
    },
    width: row.width,
    height: row.height,
    capturedAt: row.captured_at,
  };
}
