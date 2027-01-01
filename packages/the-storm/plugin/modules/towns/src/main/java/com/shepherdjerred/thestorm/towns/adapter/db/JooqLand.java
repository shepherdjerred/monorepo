package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_CLAIM;

import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.LandRegistry;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** Land metadata is committed alongside the associated claims and town membership. */
abstract class JooqLand extends JooqGuestRecords {
  @Override
  public CompletableFuture<Void> addClaims(
      com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan plan, Instant at, Town town) {
    return write(dsl -> {
      JooqLand.add(dsl, plan, at);
      JooqTownsStore.saveTown(dsl, town);
    });
  }

  @Override
  public CompletableFuture<Void> addClaim(Claim claim, Instant at) {
    return write(dsl -> {
      JooqTownsStore.insertClaim(dsl, claim, at);
      JooqLand.anchor(dsl, claim.townId().toString());
    });
  }

  @Override
  public CompletableFuture<Void> addClaimAndSaveTown(Claim claim, Instant at, Town town) {
    if (!claim.townId().equals(town.id())) {
      throw new IllegalArgumentException("claim and town ids differ");
    }
    return write(dsl -> {
      JooqTownsStore.insertClaim(dsl, claim, at);
      JooqTownsStore.saveTown(dsl, town);
    });
  }

  @Override
  public CompletableFuture<Void> removeClaim(ChunkPos chunk) {
    return write(dsl -> remove(dsl, chunk, DSL.noCondition()));
  }

  @Override
  public CompletableFuture<Void> removeClaims(List<Claim> claims) {
    var selection = List.copyOf(claims);
    return write(dsl ->
        selection.forEach(claim ->
            remove(dsl, claim.chunk(), TOWNS_CLAIM.TOWN_ID.eq(claim.townId().toString()))));
  }

  private static void remove(DSLContext dsl, ChunkPos chunk, Condition holder) {
    JooqLand.clearZone(dsl, chunk);
    JooqLandAccess.clear(dsl, chunk);
    JooqTownsStore.deleteSettings(dsl, chunk);
    var deleted =
        dsl.deleteFrom(TOWNS_CLAIM)
            .where(
                TOWNS_CLAIM.WORLD.eq(chunk.world()),
                TOWNS_CLAIM.CHUNK_X.eq(chunk.x()),
                TOWNS_CLAIM.CHUNK_Z.eq(chunk.z()),
                holder)
            .execute();
    if (deleted != 1) {
      throw new IllegalStateException("claim " + chunk + " is not stored");
    }
  }

  static LandRegistry.Snapshot loadLand(DSLContext dsl) {
    var centers = new HashMap<UUID, ChunkPos>();
    for (var row : dsl.fetch("select town_id, world, chunk_x, chunk_z from towns_center")) {
      centers.put(
          UUID.fromString(row.get(0, String.class)),
          new ChunkPos(
              row.get(1, String.class), row.get(2, Integer.class), row.get(3, Integer.class)));
    }
    var paid =
        new HashMap<
            com.shepherdjerred.thestorm.towns.domain.claiming.OutpostSlots.Holding, Integer>();
    for (var row :
        dsl.fetch(
            "select town_id, world, max(slot) from towns_outpost_slot group by town_id, world")) {
      paid.put(
          new com.shepherdjerred.thestorm.towns.domain.claiming.OutpostSlots.Holding(
              UUID.fromString(row.get(0, String.class)), row.get(1, String.class)),
          row.get(2, Integer.class));
    }
    var charters = new HashMap<UUID, TownCharter>();
    for (var row : dsl.fetch("select town_id, rule, enabled from towns_charter")) {
      var id = UUID.fromString(row.get(0, String.class));
      var current = charters.getOrDefault(id, TownCharter.Preset.STANDARD.charter());
      charters.put(
          id,
          current.with(
              TownCharter.Rule.valueOf(row.get(1, String.class)), row.get(2, Integer.class) == 1));
    }
    var zones = new HashMap<ChunkPos, LandZone>();
    for (var row : dsl.fetch("select world, chunk_x, chunk_z, zone from towns_land_zone")) {
      var chunk =
          new ChunkPos(
              row.get(0, String.class), row.get(1, Integer.class), row.get(2, Integer.class));
      zones.put(chunk, LandZone.valueOf(row.get(3, String.class)));
    }
    return new LandRegistry.Snapshot(
        new LandRegistry.Geography(centers, paid),
        new LandRegistry.Rules(charters, zones),
        JooqNations.load(dsl),
        JooqLandAccess.load(dsl));
  }

  @Override
  public CompletableFuture<Void> saveAccess(LandReceipt receipt, Optional<Claim> claim) {
    return write(dsl -> {
      JooqLandAccess.save(dsl, receipt);
      claim.ifPresent(c -> JooqTownsStore.saveClaim(dsl, c));
    });
  }

  @Override
  public CompletableFuture<Void> editLand(LandEdit edit) {
    return write(dsl -> {
      switch (edit) {
        case LandEdit.Diplomacy change -> JooqNations.save(dsl, change);
        case LandEdit.Settings settings -> {
          for (var rule : TownCharter.Rule.values()) {
            dsl.execute(
                "insert or replace into towns_charter(town_id,rule,enabled) values (?,?,?)",
                edit.town().toString(),
                rule.name(),
                settings.after().enabled().contains(rule) ? 1 : 0);
          }
        }
        case LandEdit.Zone zone -> saveZone(dsl, zone);
      }
    });
  }

  private static void saveZone(DSLContext dsl, LandEdit.Zone zone) {
    var c = zone.chunk();
    clearZone(dsl, c);
    if (zone.after() != LandZone.OPEN) {
      int n =
          dsl.execute(
              """
              insert into towns_land_zone(world,chunk_x,chunk_z,zone)
              select world,chunk_x,chunk_z,? from towns_claim where world=? and chunk_x=? and chunk_z=?
              and town_id=? and resident_id is null
              """,
              zone.after().name(),
              c.world(),
              c.x(),
              c.z(),
              zone.town().toString());
      if (n != 1) throw new IllegalStateException("No longer a shared claim: " + c);
    }
  }

  static void clearZone(DSLContext dsl, ChunkPos chunk) {
    dsl.execute(
        "delete from towns_land_zone where world=? and chunk_x=? and chunk_z=?",
        chunk.world(),
        chunk.x(),
        chunk.z());
  }

  static void anchor(DSLContext dsl, String id) {
    dsl.execute(
        """
        insert or ignore into towns_center(town_id, world, chunk_x, chunk_z)
        select c.town_id, c.world, c.chunk_x, c.chunk_z
        from towns_claim c join towns_town t on c.town_id = t.id
        where c.town_id = ? and t.kind = 'TOWN'
        and not exists(select 1 from towns_center where town_id = c.town_id)
        order by c.claimed_at, c.world, c.chunk_x, c.chunk_z limit 1
        """,
        id);
  }

  static void add(DSLContext dsl, ClaimPlan plan, Instant at) {
    String id = plan.town().toString();
    if (plan.owned() == 0) {
      dsl.execute(
          """
          insert or ignore into towns_center(town_id, world, chunk_x, chunk_z)
          select id, ?, ?, ? from towns_town where id = ? and kind = 'TOWN'
          """,
          plan.center().world(),
          plan.center().x(),
          plan.center().z(),
          id);
    }
    for (var claim : plan.additions()) {
      JooqTownsStore.insertClaim(dsl, claim, at);
    }
  }

  static void delete(DSLContext dsl, String townId) {
    dsl.execute("delete from towns_land_current where town_id=?", townId);
    dsl.execute("delete from towns_nation_link where town_id=? and joined=0", townId);
    dsl.execute(
        """
        delete from towns_land_zone where (world,chunk_x,chunk_z) in (
          select world,chunk_x,chunk_z from towns_claim where town_id=?)
        """,
        townId);
    dsl.execute("delete from towns_charter where town_id = ?", townId);
    dsl.execute("delete from towns_outpost_slot where town_id = ?", townId);
    dsl.execute("delete from towns_center where town_id = ?", townId);
  }
}
