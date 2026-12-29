package com.shepherdjerred.thestorm.towns.adapter.db;

import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.Record;

/** The current pointer is replaced only if the predecessor matches the reviewed operation. */
final class JooqLandAccess {
  private JooqLandAccess() {}

  static List<LandReceipt> load(DSLContext dsl) {
    return dsl.fetch(
            "select r.* from towns_land_receipt r join towns_land_current c on c.operation=r.operation")
        .map(JooqLandAccess::row);
  }

  static Optional<LandReceipt> receipt(DSLContext dsl, UUID operation) {
    return dsl.fetchOptional(
            "select * from towns_land_receipt where operation=?", operation.toString())
        .map(JooqLandAccess::row);
  }

  private static LandReceipt row(Record row) {
    var world = row.get("world", String.class);
    var chunk =
        world.isEmpty()
            ? Optional.<ChunkPos>empty()
            : Optional.of(
                new ChunkPos(
                    world, row.get("chunk_x", Integer.class), row.get("chunk_z", Integer.class)));
    return new LandReceipt(
        new LandReceipt.Key(
            UUID.fromString(row.get("town_id", String.class)),
            UUID.fromString(row.get("target", String.class)),
            LandReceipt.Kind.valueOf(row.get("scope", String.class)),
            chunk),
        new LandReceipt.Version(
            UUID.fromString(row.get("operation", String.class)),
            UUID.fromString(row.get("actor", String.class)),
            Instant.ofEpochMilli(row.get("changed_at", Long.class)),
            Optional.ofNullable(row.get("previous", String.class)).map(UUID::fromString)),
        new LandReceipt.Terms(
            Optional.ofNullable(row.get("expires_at", Long.class)).map(Instant::ofEpochMilli),
            row.get("revoked", Integer.class) == 1,
            row.get("reason", String.class)));
  }

  static void save(DSLContext dsl, LandReceipt receipt) {
    var world = receipt.chunk().map(ChunkPos::world).orElse("");
    int x = receipt.chunk().map(ChunkPos::x).orElse(0);
    int z = receipt.chunk().map(ChunkPos::z).orElse(0);
    String town = receipt.town().toString();
    String player = receipt.target().toString();
    String scope = receipt.scope().name();
    String operation = receipt.operation().toString();
    var previous =
        dsl.fetchOptional(
                """
                select operation from towns_land_current where town_id=? and target=? and scope=?
                and world=? and chunk_x=? and chunk_z=?
                """,
                town,
                player,
                scope,
                world,
                x,
                z)
            .map(r -> UUID.fromString(r.get(0, String.class)));
    if (!previous.equals(receipt.previous()))
      throw new IllegalStateException("Grant changed during review");
    dsl.execute(
        """
        insert into towns_land_receipt(operation,actor,town_id,target,scope,world,chunk_x,chunk_z,
            changed_at,expires_at,revoked,previous,reason) values (?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        operation,
        receipt.actor().toString(),
        town,
        player,
        scope,
        world,
        x,
        z,
        receipt.at().toEpochMilli(),
        receipt.expires().map(Instant::toEpochMilli).orElse(null),
        receipt.revoked() ? 1 : 0,
        previous.map(UUID::toString).orElse(null),
        receipt.reason());
    dsl.execute(
        """
        insert or replace into towns_land_current(town_id,target,scope,world,chunk_x,chunk_z,operation)
        values (?,?,?,?,?,?,?)
        """,
        town,
        player,
        scope,
        world,
        x,
        z,
        operation);
    if (receipt.scope() == LandReceipt.Kind.VISITOR) {
      if (receipt.revoked())
        dsl.execute("delete from towns_guest_pass where town_id=? and guest_id=?", town, player);
      else
        dsl.execute(
            """
            insert or replace into towns_guest_pass(town_id,guest_id,granted_by,expires_at) values (?,?,?,?)
            """,
            town,
            player,
            receipt.actor().toString(),
            receipt.expires().orElseThrow().toEpochMilli());
    }
  }

  static void depart(DSLContext dsl, UUID town, UUID departed) {
    dsl.execute(
        """
        delete from towns_land_current where town_id=? and scope in ('TRUST','HOME')
        and (target=? or (world,chunk_x,chunk_z) in
            (select world,chunk_x,chunk_z from towns_claim where town_id=? and resident_id=?))
        """,
        town.toString(),
        departed.toString(),
        town.toString(),
        departed.toString());
    dsl.execute(
        """
        delete from towns_claim_trust where (world,chunk_x,chunk_z) in
            (select world,chunk_x,chunk_z from towns_claim where town_id=? and resident_id=?)
        """,
        town.toString(),
        departed.toString());
  }

  static void resetIfReassigned(DSLContext dsl, Claim claim) {
    var c = claim.chunk();
    dsl.execute(
        """
        delete from towns_land_current where world=? and chunk_x=? and chunk_z=? and exists(
            select 1 from towns_claim where world=? and chunk_x=? and chunk_z=? and resident_id is not ?)
        """,
        c.world(),
        c.x(),
        c.z(),
        c.world(),
        c.x(),
        c.z(),
        claim.resident().map(UUID::toString).orElse(null));
  }

  static void clear(DSLContext dsl, ChunkPos chunk) {
    dsl.execute(
        "delete from towns_land_current where world=? and chunk_x=? and chunk_z=?",
        chunk.world(),
        chunk.x(),
        chunk.z());
  }
}
