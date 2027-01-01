package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_CAMP_NOTICE;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_CLAIM;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_CLAIM_FLAG;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_CLAIM_TRUST;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_MEMBER;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_PENDING_PAYOUT;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_TOWN;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.towns.app.HeritageTownImport;
import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.TownPayout;
import com.shepherdjerred.thestorm.towns.app.TownRoles;
import com.shepherdjerred.thestorm.towns.app.TownsSnapshot;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.town.StaffGrants;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownKind;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Instant;
import java.time.InstantSource;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/**
 * Towns and claims in SQLite. Every write runs in one transaction on the database's writer thread;
 * the load reads everything in one transaction so it sees one consistent state. Stored values that
 * do not parse (an unknown role or flag, a malformed id) fail the load rather than being skipped.
 */
public final class JooqTownsStore extends JooqLand implements TownRoles {

  private final StormDatabase database;
  private final CopyOnWriteArrayList<Runnable> roleListeners = new CopyOnWriteArrayList<>();

  private final InstantSource time;

  /** For callers from before member join times. Goes away in the next batch. */
  public JooqTownsStore(StormDatabase database) {
    this(database, InstantSource.system());
  }

  public JooqTownsStore(StormDatabase database, InstantSource time) {
    this.database = database;
    this.time = time;
  }

  /**
   * Reads everything on the writer thread, in one transaction, so the snapshot includes every write
   * queued before it and none queued after: a reload after a failed save never misses a save that
   * was still in flight.
   */
  @Override
  public CompletableFuture<TownsSnapshot> loadAll() {
    return database.write(JooqTownsStore::load);
  }

  @Override
  public CompletableFuture<List<RoleTown>> rosters() {
    return database.read(dsl ->
        loadTowns(dsl).stream()
            .filter(town -> !town.isCamp() && !town.historicalCustody())
            .map(town -> new RoleTown(town.id(), town.name(), List.copyOf(town.members().keySet())))
            .toList());
  }

  @Override
  public Cancellable onChange(Runnable listener) {
    roleListeners.add(listener);
    return () -> roleListeners.remove(listener);
  }

  public void rolesChanged() {
    roleListeners.forEach(Runnable::run);
  }

  private <T extends @org.jspecify.annotations.Nullable Object> CompletableFuture<T> reportRoles(
      CompletableFuture<T> write) {
    return write.thenApply(result -> {
      rolesChanged();
      return result;
    });
  }

  /** Imports catalogued towns and their receipts atomically, without replacing player data. */
  public CompletableFuture<HeritageTownImport.Plan> importHeritage(
      List<HeritageSite> sites, Instant now) {
    return database.write(dsl -> {
      var existing = load(dsl).towns();
      var completed = new HashSet<UUID>();
      for (var row : dsl.fetch("select town_id from towns_heritage_import")) {
        completed.add(UUID.fromString(row.get(0, String.class)));
      }
      // Existing historical identities may have been imported by an earlier restoration.
      for (var site : sites) {
        var id = site.activeTownId();
        if (id.isPresent()
            && existing.stream().anyMatch(town -> town.id().equals(id.orElseThrow()))
            && completed.add(id.orElseThrow())) {
          dsl.execute(
              "insert into towns_heritage_import (town_id) values (?)",
              id.orElseThrow().toString());
        }
      }
      var plan = HeritageTownImport.plan(sites, existing, completed, now);
      for (var town : plan.towns()) {
        dsl.insertInto(TOWNS_TOWN)
            .set(TOWNS_TOWN.ID, town.id().toString())
            .set(TOWNS_TOWN.NAME, town.name())
            .set(TOWNS_TOWN.CREATED_AT, town.createdAt().toEpochMilli())
            .set(TOWNS_TOWN.GOVERNOR_LEVEL, town.governorLevel())
            .set(TOWNS_TOWN.KIND, town.kind().name())
            .set(TOWNS_TOWN.HISTORICAL_CUSTODY, town.historicalCustody() ? 1 : 0)
            .set(TOWNS_TOWN.EXPIRY_WARNED, 0)
            .execute();
        insertMembers(dsl, town);
        dsl.execute("insert into towns_heritage_import (town_id) values (?)", town.id().toString());
      }
      return plan;
    });
  }

  private static List<Town> loadTowns(DSLContext dsl) {
    var members = new HashMap<UUID, Map<UUID, TownRole>>();
    for (var row : dsl.selectFrom(TOWNS_MEMBER).fetch()) {
      members
          .computeIfAbsent(UUID.fromString(row.getTownId()), town -> new HashMap<>())
          .put(UUID.fromString(row.getPlayerId()), TownRole.valueOf(row.getRole()));
    }
    return dsl.selectFrom(TOWNS_TOWN)
        .orderBy(TOWNS_TOWN.CREATED_AT, TOWNS_TOWN.ID)
        .fetch(row -> {
          var id = UUID.fromString(row.getId());
          return new Town(
              id,
              row.getName(),
              Instant.ofEpochMilli(row.getCreatedAt()),
              members.getOrDefault(id, Map.of()),
              row.getGovernorLevel(),
              TownKind.valueOf(row.getKind()),
              Optional.ofNullable(row.getLastActiveAt()).map(Instant::ofEpochMilli),
              row.getActiveDays(),
              row.getExpiryWarned() != 0,
              row.getHistoricalCustody() != 0,
              row.getAutoClaim() != 0,
              new StaffGrants(
                  row.getBonusChunks(),
                  Optional.ofNullable(row.getKeptUntilAt()).map(Instant::ofEpochMilli)));
        });
  }

  private static TownsSnapshot load(DSLContext dsl) {
    var towns = loadTowns(dsl);
    var flags = new HashMap<ChunkPos, Set<ClaimFlag>>();
    for (var row : dsl.selectFrom(TOWNS_CLAIM_FLAG).fetch()) {
      flags
          .computeIfAbsent(
              new ChunkPos(row.getWorld(), row.getChunkX(), row.getChunkZ()),
              chunk -> EnumSet.noneOf(ClaimFlag.class))
          .add(ClaimFlag.valueOf(row.getFlag()));
    }
    var trusted = new HashMap<ChunkPos, Set<UUID>>();
    for (var row : dsl.selectFrom(TOWNS_CLAIM_TRUST).fetch()) {
      trusted
          .computeIfAbsent(
              new ChunkPos(row.getWorld(), row.getChunkX(), row.getChunkZ()),
              chunk -> new HashSet<>())
          .add(UUID.fromString(row.getPlayerId()));
    }
    var claims =
        dsl.selectFrom(TOWNS_CLAIM)
            .orderBy(
                TOWNS_CLAIM.CLAIMED_AT, TOWNS_CLAIM.WORLD, TOWNS_CLAIM.CHUNK_X, TOWNS_CLAIM.CHUNK_Z)
            .fetch(row -> {
              var chunk = new ChunkPos(row.getWorld(), row.getChunkX(), row.getChunkZ());
              return new Claim(
                  chunk,
                  UUID.fromString(row.getTownId()),
                  new ClaimFlags(flags.getOrDefault(chunk, Set.of()), row.getFriendsOff() == 1),
                  trusted.getOrDefault(chunk, Set.of()),
                  Optional.ofNullable(row.getResidentId()).map(UUID::fromString));
            });
    return new TownsSnapshot(
        towns,
        claims,
        new TownsSnapshot.Agreements(passes(dsl), alliances(dsl)),
        JooqLand.loadLand(dsl));
  }

  @Override
  public CompletableFuture<Void> createTown(Town town) {
    return reportRoles(
        write(dsl -> {
          var id = town.id().toString();
          dsl.insertInto(TOWNS_TOWN)
              .set(TOWNS_TOWN.ID, id)
              .set(TOWNS_TOWN.CREATED_AT, town.createdAt().toEpochMilli())
              .set(TownColumns.of(town))
              .execute();
          insertMembers(dsl, town);
          JooqMemberJoins.stampNewcomers(dsl, id, Set.of(), time.instant());
        }));
  }

  /**
   * Replaces the town's row and its members. Members are deleted before they are inserted, so a
   * handover never has two owners, even for a moment.
   */
  @Override
  public CompletableFuture<Void> saveTown(Town town) {
    return reportRoles(
        write(dsl -> JooqMemberJoins.stamping(dsl, town, time, () -> saveTown(dsl, town))));
  }

  /** Leaving releases land permissions. Ownership and explicit lock grants stay with the player. */
  @Override
  public CompletableFuture<Set<UUID>> saveDeparture(Town town, UUID departed) {
    if (town.members().containsKey(departed)) {
      throw new IllegalArgumentException("departed player remains a town member");
    }
    return reportRoles(
        database.write(dsl -> {
          if (!dsl.fetchExists(
              TOWNS_MEMBER,
              TOWNS_MEMBER.TOWN_ID.eq(town.id().toString()),
              TOWNS_MEMBER.PLAYER_ID.eq(departed.toString()))) {
            throw new IllegalStateException("departed player is not a stored member of this town");
          }
          saveTown(dsl, town);
          JooqLandAccess.depart(dsl, town.id(), departed);
          dsl.deleteFrom(TOWNS_CLAIM_TRUST)
              .where(TOWNS_CLAIM_TRUST.PLAYER_ID.eq(departed.toString()))
              .and(
                  DSL.row(
                          TOWNS_CLAIM_TRUST.WORLD,
                          TOWNS_CLAIM_TRUST.CHUNK_X,
                          TOWNS_CLAIM_TRUST.CHUNK_Z)
                      .in(
                          DSL.select(TOWNS_CLAIM.WORLD, TOWNS_CLAIM.CHUNK_X, TOWNS_CLAIM.CHUNK_Z)
                              .from(TOWNS_CLAIM)
                              .where(TOWNS_CLAIM.TOWN_ID.eq(town.id().toString()))))
              .execute();
          dsl.update(TOWNS_CLAIM)
              .set(TOWNS_CLAIM.RESIDENT_ID, (String) null)
              .where(TOWNS_CLAIM.TOWN_ID.eq(town.id().toString()))
              .and(TOWNS_CLAIM.RESIDENT_ID.eq(departed.toString()))
              .execute();
          return Set.<UUID>of();
        }));
  }

  static void saveTown(DSLContext dsl, Town town) {
    var id = town.id().toString();
    var updated =
        dsl.update(TOWNS_TOWN).set(TownColumns.of(town)).where(TOWNS_TOWN.ID.eq(id)).execute();
    if (updated != 1) {
      throw new IllegalStateException("town " + town.id() + " is not stored");
    }
    var joined = JooqMemberJoins.read(dsl, id);
    dsl.deleteFrom(TOWNS_MEMBER).where(TOWNS_MEMBER.TOWN_ID.eq(id)).execute();
    insertMembers(dsl, town);
    JooqMemberJoins.restore(dsl, joined);
    if (!town.isCamp()) JooqLand.anchor(dsl, id);
  }

  private static void insertMembers(DSLContext dsl, Town town) {
    for (var member : town.members().entrySet()) {
      dsl.insertInto(TOWNS_MEMBER)
          .set(TOWNS_MEMBER.PLAYER_ID, member.getKey().toString())
          .set(TOWNS_MEMBER.TOWN_ID, town.id().toString())
          .set(TOWNS_MEMBER.ROLE, member.getValue().name())
          .execute();
    }
  }

  /** Deletes a town or camp and everything that belongs to it; fails when it is not stored. */
  private static void deleteTownRows(DSLContext dsl, String id) {
    JooqLand.delete(dsl, id);
    var chunks =
        DSL.select(TOWNS_CLAIM.WORLD, TOWNS_CLAIM.CHUNK_X, TOWNS_CLAIM.CHUNK_Z)
            .from(TOWNS_CLAIM)
            .where(TOWNS_CLAIM.TOWN_ID.eq(id));
    dsl.deleteFrom(TOWNS_CLAIM_TRUST)
        .where(
            DSL.row(TOWNS_CLAIM_TRUST.WORLD, TOWNS_CLAIM_TRUST.CHUNK_X, TOWNS_CLAIM_TRUST.CHUNK_Z)
                .in(chunks))
        .execute();
    dsl.deleteFrom(TOWNS_CLAIM_FLAG)
        .where(
            DSL.row(TOWNS_CLAIM_FLAG.WORLD, TOWNS_CLAIM_FLAG.CHUNK_X, TOWNS_CLAIM_FLAG.CHUNK_Z)
                .in(chunks))
        .execute();
    dsl.deleteFrom(TOWNS_CLAIM).where(TOWNS_CLAIM.TOWN_ID.eq(id)).execute();
    dsl.deleteFrom(TOWNS_MEMBER).where(TOWNS_MEMBER.TOWN_ID.eq(id)).execute();
    deleteGuestRecords(dsl, id);
    if (dsl.deleteFrom(TOWNS_TOWN).where(TOWNS_TOWN.ID.eq(id)).execute() != 1) {
      throw new IllegalStateException("town " + id + " is not stored");
    }
  }

  @Override
  public CompletableFuture<Void> deleteTown(TownPayout payout) {
    return reportRoles(
        write(dsl -> {
          var id = payout.townId().toString();
          deleteTownRows(dsl, id);
          dsl.insertInto(TOWNS_PENDING_PAYOUT)
              .set(TOWNS_PENDING_PAYOUT.TOWN_ID, id)
              .set(TOWNS_PENDING_PAYOUT.OWNER_ID, payout.ownerId().toString())
              .set(TOWNS_PENDING_PAYOUT.TRANSFER_KEY, payout.transferKey().toString())
              .execute();
        }));
  }

  @Override
  public CompletableFuture<Void> deleteCamp(UUID townId, Map<UUID, String> notices) {
    return write(dsl -> {
      deleteTownRows(dsl, townId.toString());
      for (var notice : notices.entrySet()) {
        var player = notice.getKey().toString();
        dsl.deleteFrom(TOWNS_CAMP_NOTICE).where(TOWNS_CAMP_NOTICE.PLAYER_ID.eq(player)).execute();
        dsl.insertInto(TOWNS_CAMP_NOTICE)
            .set(TOWNS_CAMP_NOTICE.PLAYER_ID, player)
            .set(TOWNS_CAMP_NOTICE.MESSAGE, notice.getValue())
            .execute();
      }
    });
  }

  @Override
  public CompletableFuture<Optional<String>> notice(UUID player) {
    return database.write(dsl ->
        JooqNations.notice(
            dsl,
            player,
            Optional.ofNullable(
                dsl.select(TOWNS_CAMP_NOTICE.MESSAGE)
                    .from(TOWNS_CAMP_NOTICE)
                    .where(TOWNS_CAMP_NOTICE.PLAYER_ID.eq(player.toString()))
                    .fetchOne(TOWNS_CAMP_NOTICE.MESSAGE))));
  }

  @Override
  public CompletableFuture<Void> clearNotice(UUID player) {
    return write(dsl -> {
      dsl.execute("delete from towns_alliance_notice where player_id=?", player.toString());
      dsl.deleteFrom(TOWNS_CAMP_NOTICE)
          .where(TOWNS_CAMP_NOTICE.PLAYER_ID.eq(player.toString()))
          .execute();
    });
  }

  @Override
  public CompletableFuture<List<TownPayout>> pendingPayouts() {
    return database.write(dsl ->
        dsl.selectFrom(TOWNS_PENDING_PAYOUT)
            .orderBy(TOWNS_PENDING_PAYOUT.TOWN_ID)
            .fetch(row ->
                new TownPayout(
                    UUID.fromString(row.getTownId()),
                    UUID.fromString(row.getOwnerId()),
                    UUID.fromString(row.getTransferKey()))));
  }

  @Override
  public CompletableFuture<Void> clearPayout(TownPayout payout) {
    return write(dsl -> {
      var deleted =
          dsl.deleteFrom(TOWNS_PENDING_PAYOUT)
              .where(TOWNS_PENDING_PAYOUT.TOWN_ID.eq(payout.townId().toString()))
              .and(TOWNS_PENDING_PAYOUT.OWNER_ID.eq(payout.ownerId().toString()))
              .and(TOWNS_PENDING_PAYOUT.TRANSFER_KEY.eq(payout.transferKey().toString()))
              .execute();
      if (deleted == 0
          && dsl.fetchExists(
              TOWNS_PENDING_PAYOUT, TOWNS_PENDING_PAYOUT.TOWN_ID.eq(payout.townId().toString()))) {
        throw new IllegalStateException("town payout intent changed: " + payout);
      }
    });
  }

  static void insertClaim(DSLContext dsl, Claim claim, Instant at) {
    var chunk = claim.chunk();
    dsl.insertInto(TOWNS_CLAIM)
        .set(TOWNS_CLAIM.FRIENDS_OFF, claim.flags().friendsOff() ? 1 : 0)
        .set(TOWNS_CLAIM.WORLD, chunk.world())
        .set(TOWNS_CLAIM.CHUNK_X, chunk.x())
        .set(TOWNS_CLAIM.CHUNK_Z, chunk.z())
        .set(TOWNS_CLAIM.TOWN_ID, claim.townId().toString())
        .set(TOWNS_CLAIM.CLAIMED_AT, at.toEpochMilli())
        .set(TOWNS_CLAIM.RESIDENT_ID, claim.resident().map(UUID::toString).orElse(null))
        .execute();
    insertSettings(dsl, claim);
  }

  @Override
  public CompletableFuture<Void> saveClaim(Claim claim) {
    return write(dsl -> saveClaim(dsl, claim));
  }

  @Override
  public CompletableFuture<Void> saveClaims(List<Claim> claims) {
    return write(dsl -> claims.forEach(claim -> saveClaim(dsl, claim)));
  }

  @Override
  public CompletableFuture<Optional<LandReceipt>> landReceipt(UUID operation) {
    return database.write(dsl -> JooqLandAccess.receipt(dsl, operation));
  }

  static void saveClaim(DSLContext dsl, Claim claim) {
    var chunk = claim.chunk();
    var stored =
        dsl.fetchExists(
            TOWNS_CLAIM,
            TOWNS_CLAIM.WORLD.eq(chunk.world()),
            TOWNS_CLAIM.CHUNK_X.eq(chunk.x()),
            TOWNS_CLAIM.CHUNK_Z.eq(chunk.z()),
            TOWNS_CLAIM.TOWN_ID.eq(claim.townId().toString()));
    if (!stored) {
      throw new IllegalStateException("claim " + chunk + " is not stored for that town");
    }
    JooqLandAccess.resetIfReassigned(dsl, claim);
    deleteSettings(dsl, chunk);
    insertSettings(dsl, claim);
    dsl.update(TOWNS_CLAIM)
        .set(TOWNS_CLAIM.FRIENDS_OFF, claim.flags().friendsOff() ? 1 : 0)
        .set(TOWNS_CLAIM.RESIDENT_ID, claim.resident().map(UUID::toString).orElse(null))
        .where(
            TOWNS_CLAIM.WORLD.eq(chunk.world()),
            TOWNS_CLAIM.CHUNK_X.eq(chunk.x()),
            TOWNS_CLAIM.CHUNK_Z.eq(chunk.z()))
        .execute();
  }

  /** Runs {@code work} in a write transaction. */
  @Override
  CompletableFuture<Void> write(Consumer<DSLContext> work) {
    return database
        .write(dsl -> {
          work.accept(dsl);
          return Boolean.TRUE;
        })
        .thenAccept(done -> {});
  }

  /** Inserts the claim's flags and trusted players. */
  private static void insertSettings(DSLContext dsl, Claim claim) {
    var chunk = claim.chunk();
    for (var flag : claim.flags().enabled()) {
      dsl.insertInto(TOWNS_CLAIM_FLAG)
          .set(TOWNS_CLAIM_FLAG.WORLD, chunk.world())
          .set(TOWNS_CLAIM_FLAG.CHUNK_X, chunk.x())
          .set(TOWNS_CLAIM_FLAG.CHUNK_Z, chunk.z())
          .set(TOWNS_CLAIM_FLAG.FLAG, flag.name())
          .execute();
    }
    for (var player : claim.trusted()) {
      dsl.insertInto(TOWNS_CLAIM_TRUST)
          .set(TOWNS_CLAIM_TRUST.WORLD, chunk.world())
          .set(TOWNS_CLAIM_TRUST.CHUNK_X, chunk.x())
          .set(TOWNS_CLAIM_TRUST.CHUNK_Z, chunk.z())
          .set(TOWNS_CLAIM_TRUST.PLAYER_ID, player.toString())
          .execute();
    }
  }

  static void deleteSettings(DSLContext dsl, ChunkPos chunk) {
    dsl.deleteFrom(TOWNS_CLAIM_FLAG)
        .where(
            TOWNS_CLAIM_FLAG.WORLD.eq(chunk.world()),
            TOWNS_CLAIM_FLAG.CHUNK_X.eq(chunk.x()),
            TOWNS_CLAIM_FLAG.CHUNK_Z.eq(chunk.z()))
        .execute();
    dsl.deleteFrom(TOWNS_CLAIM_TRUST)
        .where(
            TOWNS_CLAIM_TRUST.WORLD.eq(chunk.world()),
            TOWNS_CLAIM_TRUST.CHUNK_X.eq(chunk.x()),
            TOWNS_CLAIM_TRUST.CHUNK_Z.eq(chunk.z()))
        .execute();
  }
}
