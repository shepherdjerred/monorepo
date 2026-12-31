package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_CLAIM;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_JOIN_RECORDING;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_LEASES;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_MEMBER;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_PVP;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_TOWN;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.towns.domain.pvp.PvpRules;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/** SQLite analytics queries over towns, members, claims, leases and personal PvP switches. */
public final class JooqTownAnalyticsRead implements TownAnalyticsRead {

  private static final String OWNER_ROLE = "OWNER";
  private static final String CAMP_KIND = "CAMP";
  private static final String LEASE_HELD = "HELD";

  private final StormDatabase database;
  private final InstantSource time;

  public JooqTownAnalyticsRead(StormDatabase database, InstantSource time) {
    this.database = database;
    this.time = time;
  }

  @Override
  public CompletableFuture<List<TownDirectoryEntry>> directory() {
    var nowMillis = time.millis();
    return database.read(dsl -> readDirectory(dsl, nowMillis));
  }

  /** Reads on the writer thread, in one transaction, so no nation names a town already gone. */
  @Override
  public CompletableFuture<Roster> roster() {
    return database.write(JooqTownAnalyticsRead::readRoster);
  }

  @Override
  public CompletableFuture<PlayerTownExtras> playerExtras(UUID player, Instant now) {
    var playerId = player.toString();
    var nowMillis = now.toEpochMilli();
    return database.read(dsl -> readPlayerExtras(dsl, playerId, nowMillis));
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(JooqTownAnalyticsRead::readKnownPlayers);
  }

  private static List<TownDirectoryEntry> readDirectory(DSLContext dsl, long nowMillis) {
    var members = readMembers(dsl);
    var claims = readClaims(dsl);
    var leasesByTown = readActiveLeases(dsl, nowMillis, members.townOfPlayer());
    var towns =
        dsl.select(
                TOWNS_TOWN.ID,
                TOWNS_TOWN.NAME,
                TOWNS_TOWN.KIND,
                TOWNS_TOWN.HISTORICAL_CUSTODY,
                TOWNS_TOWN.GOVERNOR_LEVEL,
                TOWNS_TOWN.CREATED_AT)
            .from(TOWNS_TOWN)
            .orderBy(TOWNS_TOWN.CREATED_AT.asc(), TOWNS_TOWN.ID.asc())
            .fetch();
    var entries = new ArrayList<TownDirectoryEntry>(towns.size());
    for (var row : towns) {
      var townId = UUID.fromString(row.value1());
      var claim = claims.get(townId);
      entries.add(
          new TownDirectoryEntry(
              townId,
              row.value2(),
              townKind(row.value3(), row.value4()),
              row.value5(),
              Instant.ofEpochMilli(row.value6()),
              members.owners().get(townId),
              members.counts().getOrDefault(townId, 0),
              claim == null ? 0 : claim.totalClaims,
              claim == null ? null : claim.world,
              claim == null ? null : claim.homeX(),
              claim == null ? null : claim.homeZ(),
              leasesByTown.getOrDefault(townId, 0)));
    }
    return List.copyOf(entries);
  }

  private static Roster readRoster(DSLContext dsl) {
    var members = new HashMap<String, List<Resident>>();
    for (var row : dsl.selectFrom(TOWNS_MEMBER).orderBy(TOWNS_MEMBER.PLAYER_ID).fetch()) {
      var joinedAt = row.getJoinedAt();
      members
          .computeIfAbsent(row.getTownId(), ignored -> new ArrayList<>())
          .add(
              new Resident(
                  UUID.fromString(row.getPlayerId()),
                  TownRole.valueOf(row.getRole()).name().toLowerCase(Locale.ROOT),
                  joinedAt == null ? null : Instant.ofEpochMilli(joinedAt)));
    }
    var claims = new HashMap<String, List<ClaimedChunk>>();
    for (var row :
        dsl.selectFrom(TOWNS_CLAIM)
            .orderBy(TOWNS_CLAIM.WORLD, TOWNS_CLAIM.CHUNK_X, TOWNS_CLAIM.CHUNK_Z)
            .fetch()) {
      claims
          .computeIfAbsent(row.getTownId(), ignored -> new ArrayList<>())
          .add(
              new ClaimedChunk(
                  row.getWorld(),
                  row.getChunkX(),
                  row.getChunkZ(),
                  Instant.ofEpochMilli(row.getClaimedAt())));
    }
    var settlements =
        dsl.selectFrom(TOWNS_TOWN)
            .orderBy(TOWNS_TOWN.ID)
            .fetch(row ->
                new Settlement(
                    new SettlementHeader(
                        UUID.fromString(row.getId()),
                        row.getName(),
                        townKind(row.getKind(), row.getHistoricalCustody())),
                    members.getOrDefault(row.getId(), List.of()),
                    claims.getOrDefault(row.getId(), List.of())));
    var since = dsl.fetchSingle(TOWNS_JOIN_RECORDING).getSince();
    return new Roster(settlements, readNations(dsl), Instant.ofEpochMilli(since));
  }

  private static List<NationEntry> readNations(DSLContext dsl) {
    return JooqNations.load(dsl).stream()
        .sorted(Comparator.comparing(Nation::id))
        .map(nation ->
            new NationEntry(
                nation.id(),
                nation.name(),
                nation.lead(),
                nation.towns().stream().sorted().toList()))
        .toList();
  }

  private static MemberIndex readMembers(DSLContext dsl) {
    var counts = new HashMap<UUID, Integer>();
    var owners = new HashMap<UUID, UUID>();
    var townOfPlayer = new HashMap<UUID, UUID>();
    var rows =
        dsl.select(TOWNS_MEMBER.TOWN_ID, TOWNS_MEMBER.PLAYER_ID, TOWNS_MEMBER.ROLE)
            .from(TOWNS_MEMBER)
            .fetch();
    for (var row : rows) {
      var townId = UUID.fromString(row.value1());
      var playerId = UUID.fromString(row.value2());
      counts.merge(townId, 1, Integer::sum);
      townOfPlayer.put(playerId, townId);
      if (OWNER_ROLE.equals(row.value3())) {
        owners.put(townId, playerId);
      }
    }
    return new MemberIndex(counts, owners, townOfPlayer);
  }

  private static Map<UUID, ClaimSummary> readClaims(DSLContext dsl) {
    var claims = new HashMap<UUID, ClaimSummary>();
    var rows =
        dsl.select(TOWNS_CLAIM.TOWN_ID, TOWNS_CLAIM.WORLD, TOWNS_CLAIM.CHUNK_X, TOWNS_CLAIM.CHUNK_Z)
            .from(TOWNS_CLAIM)
            .orderBy(
                TOWNS_CLAIM.CLAIMED_AT.asc(),
                TOWNS_CLAIM.WORLD.asc(),
                TOWNS_CLAIM.CHUNK_X.asc(),
                TOWNS_CLAIM.CHUNK_Z.asc())
            .fetch();
    for (var row : rows) {
      var townId = UUID.fromString(row.value1());
      var world = row.value2();
      var summary = claims.computeIfAbsent(townId, ignored -> new ClaimSummary(world));
      summary.add(world, row.value3(), row.value4());
    }
    return claims;
  }

  private static Map<UUID, Integer> readActiveLeases(
      DSLContext dsl, long nowMillis, Map<UUID, UUID> townOfPlayer) {
    var counts = new HashMap<UUID, Integer>();
    var owners =
        dsl.select(TOWNS_LEASES.OWNER_ID)
            .from(TOWNS_LEASES)
            .where(TOWNS_LEASES.STATE.eq(LEASE_HELD), TOWNS_LEASES.PAID_THROUGH.gt(nowMillis))
            .fetch(TOWNS_LEASES.OWNER_ID);
    for (var ownerId : owners) {
      var townId = townOfPlayer.get(UUID.fromString(ownerId));
      if (townId != null) {
        counts.merge(townId, 1, Integer::sum);
      }
    }
    return counts;
  }

  private static PlayerTownExtras readPlayerExtras(
      DSLContext dsl, String playerId, long nowMillis) {
    @Nullable Integer pvpRow =
        dsl.select(TOWNS_PVP.PVP_ON)
            .from(TOWNS_PVP)
            .where(TOWNS_PVP.PLAYER_ID.eq(playerId))
            .fetchOne(TOWNS_PVP.PVP_ON);
    boolean pvpOptIn = pvpRow == null ? PvpRules.isOn(Optional.empty()) : pvpRow == 1;
    int marketParcelsOwned =
        dsl.fetchCount(
            TOWNS_LEASES,
            TOWNS_LEASES.OWNER_ID.eq(playerId),
            TOWNS_LEASES.STATE.eq(LEASE_HELD),
            TOWNS_LEASES.PAID_THROUGH.gt(nowMillis));
    return new PlayerTownExtras(pvpOptIn, marketParcelsOwned);
  }

  private static Set<UUID> readKnownPlayers(DSLContext dsl) {
    var ids =
        dsl.selectDistinct(TOWNS_MEMBER.PLAYER_ID)
            .from(TOWNS_MEMBER)
            .fetch(row -> UUID.fromString(row.value1()));
    return Set.copyOf(ids);
  }

  private static String townKind(String storedKind, int historicalCustody) {
    if (historicalCustody != 0) {
      return "heritage";
    }
    return CAMP_KIND.equals(storedKind) ? "camp" : "town";
  }

  private record MemberIndex(
      Map<UUID, Integer> counts, Map<UUID, UUID> owners, Map<UUID, UUID> townOfPlayer) {}

  private static final class ClaimSummary {
    private final String world;
    private int totalClaims;
    private int homeWorldClaims;
    private long sumX;
    private long sumZ;

    private ClaimSummary(String world) {
      this.world = world;
    }

    private void add(String claimWorld, int chunkX, int chunkZ) {
      totalClaims++;
      if (world.equals(claimWorld)) {
        homeWorldClaims++;
        sumX += (long) chunkX * 16L + 8L;
        sumZ += (long) chunkZ * 16L + 8L;
      }
    }

    private int homeX() {
      return Math.toIntExact(Math.round((double) sumX / homeWorldClaims));
    }

    private int homeZ() {
      return Math.toIntExact(Math.round((double) sumZ / homeWorldClaims));
    }
  }
}
