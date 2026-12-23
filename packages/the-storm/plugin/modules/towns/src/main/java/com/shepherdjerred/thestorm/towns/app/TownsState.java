package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimMap;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLookup;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.town.ClaimTrust;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownDirectory;
import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Every town, member and claim, in memory. Protection checks read it on the main thread for every
 * block event, so resolving a position is a few hash lookups with no allocation for claimed land.
 *
 * <p>Main thread only. It enforces its own invariants and throws when handed data that breaks them:
 * one town per player, unique names, claims only for existing towns, one claim per chunk.
 */
public final class TownsState
    implements ClaimMap, TownDirectory, TrustLookup, LockAccess.Towns, TownMembership {

  private static final Land WILDERNESS = new Land.Wilderness();

  private RegionIndex regions;
  private com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex heritage =
      new com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex(List.of());
  private @Nullable ParcelBook parcels;
  private ClaimTrust.Friends friends = ClaimTrust.Friends.NONE;
  private java.time.InstantSource clock = java.time.InstantSource.system();
  private final Map<String, Land.RegionLand> regionLands = new HashMap<>();
  private final Map<String, AdminRegion> workAreas = new HashMap<>();
  private final GuestBook guests = new GuestBook();
  private final Map<UUID, Town> towns = new HashMap<>();
  private final Map<UUID, UUID> townOfPlayer = new HashMap<>();
  private final Map<String, UUID> townByName = new HashMap<>();
  private final Map<String, Long2ObjectOpenHashMap<Land.TownLand>> claims = new HashMap<>();
  private final Map<UUID, Set<ChunkPos>> chunksByTown = new HashMap<>();

  public TownsState(RegionIndex regions) {
    replaceRegions(regions);
  }

  @Override
  public boolean isMember(UUID player, UUID townId) {
    return townId.equals(townOfPlayer.get(player));
  }

  /** Reindexes arrival regions synchronously when a world loads or its spawn moves. */
  public void replaceRegions(RegionIndex regions) {
    this.regions = regions;
    regionLands.clear();
    for (var region : regions.all()) {
      regionLands.put(region.id(), new Land.RegionLand(region));
    }
  }

  /** Loads {@code snapshot} into an empty state. */
  public void load(TownsSnapshot snapshot) {
    if (!towns.isEmpty() || !claims.isEmpty()) {
      throw new IllegalStateException("towns are already loaded");
    }
    snapshot.towns().forEach(this::addTown);
    snapshot.claims().forEach(this::addClaim);
    guests.load(snapshot.guestPasses(), snapshot.alliances());
  }

  /** Replaces everything with {@code snapshot}, the stored truth, after a failed save. */
  public void reload(TownsSnapshot snapshot) {
    towns.clear();
    townOfPlayer.clear();
    townByName.clear();
    claims.clear();
    chunksByTown.clear();
    guests.clear();
    load(snapshot);
  }

  /** Guest passes and alliances. */
  public GuestBook guests() {
    return guests;
  }

  public RegionIndex regions() {
    return regions;
  }

  public void attachHeritage(
      com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex index) {
    if (!heritage.sites().isEmpty()) throw new IllegalStateException("heritage is already loaded");
    heritage = index;
  }

  public com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex heritage() {
    return heritage;
  }

  /** Counts friendships for claims with the friends flag on; until attached nobody has friends. */
  public void attachFriends(ClaimTrust.Friends friends) {
    this.friends = friends;
  }

  /** The clock guest pass expiry reads; the system clock until attached. */
  public void attachClock(java.time.InstantSource clock) {
    this.clock = clock;
  }

  public void attachParcels(ParcelBook parcels) {
    this.parcels = parcels;
  }

  public Optional<ParcelBook> parcels() {
    return Optional.ofNullable(parcels);
  }

  public void beginWork(AdminRegion region) {
    var existing = workAreas.putIfAbsent(region.id(), region);
    if (existing != null && !existing.equals(region)) {
      throw new IllegalStateException("work area changed during recovery: " + region.id());
    }
  }

  public void endWork(String id) {
    workAreas.remove(id);
  }

  /** What block ({@code x}, {@code y}, {@code z}) of {@code world} is: region, claim or wild. */
  public Land landAt(String world, int x, int y, int z) {
    return landAtExceptWork(
        "", new com.shepherdjerred.thestorm.towns.domain.land.BlockPos(world, x, y, z));
  }

  /** Recovery checks the underlying permission while its own write reservation remains active. */
  public Land landAtExceptWork(
      String workId, com.shepherdjerred.thestorm.towns.domain.land.BlockPos pos) {
    var world = pos.world();
    var x = pos.x();
    var y = pos.y();
    var z = pos.z();
    for (var region : workAreas.values()) {
      if (!region.id().equals(workId)
          && region.areas().all().stream().anyMatch(area -> area.contains(world, x, y, z))) {
        return new Land.WorkLand(region);
      }
    }
    return heritage.protect(pos, ordinaryLandAt(world, x, y, z));
  }

  private Land ordinaryLandAt(String world, int x, int y, int z) {
    var region = regions.regionAt(world, x, y, z);
    var parcelBook = parcels;
    var parcel = parcelBook == null ? null : parcelBook.at(world, x, y, z);
    if (parcel != null && parcelBook != null) {
      return new Land.ParcelLand(
          parcelBook.rights(parcel, region == null ? RegionProfile.PRESERVE : region.profile()));
    }
    if (region != null) {
      return regionLand(region);
    }
    var worldClaims = claims.get(world);
    if (worldClaims == null) {
      return WILDERNESS;
    }
    var claim = worldClaims.get(ChunkPos.key(x >> 4, z >> 4));
    return claim == null ? WILDERNESS : claim;
  }

  private Land.RegionLand regionLand(AdminRegion region) {
    var land = regionLands.get(region.id());
    if (land == null) {
      throw new IllegalStateException("region " + region.id() + " is not indexed");
    }
    return land;
  }

  @Override
  public Optional<Claim> claimAt(ChunkPos chunk) {
    var worldClaims = claims.get(chunk.world());
    if (worldClaims == null) {
      return Optional.empty();
    }
    return Optional.ofNullable(worldClaims.get(chunk.key())).map(Land.TownLand::claim);
  }

  @Override
  public int claimCount(UUID townId) {
    var chunks = chunksByTown.get(townId);
    return chunks == null ? 0 : chunks.size();
  }

  @Override
  public Optional<AdminRegion> regionOverlapping(ChunkPos chunk) {
    for (var site : heritage.sites()) {
      if (site.footprint().contains(chunk)) return Optional.of(site.asRegion());
    }
    for (var region : workAreas.values()) {
      if (region.areas().all().stream().anyMatch(area -> area.footprintContains(chunk))) {
        return Optional.of(region);
      }
    }
    return regions.overlapping(chunk);
  }

  @Override
  public Optional<Town> townOf(UUID player) {
    return Optional.ofNullable(townOfPlayer.get(player)).map(towns::get);
  }

  @Override
  public Optional<Town> named(String name) {
    return Optional.ofNullable(townByName.get(name.toLowerCase(Locale.ROOT))).map(towns::get);
  }

  public Optional<Town> town(UUID townId) {
    return Optional.ofNullable(towns.get(townId));
  }

  /** Historic directory names remain reserved after an imported town is renamed or disbanded. */
  public boolean heritageNameReserved(String name, Optional<UUID> requester) {
    return heritage.sites().stream()
        .anyMatch(site ->
            (site.name().equalsIgnoreCase(name) || site.activeTownName().equalsIgnoreCase(name))
                && (site.activeTownId().isEmpty() || !site.activeTownId().equals(requester)));
  }

  public Collection<Town> towns() {
    return List.copyOf(towns.values());
  }

  /** Claim chunks and admin-region footprints in {@code world}. */
  public List<ChunkPos> settledChunks(String world) {
    var settled = new ArrayList<ChunkPos>();
    addClaims(world, settled);
    addRegions(world, settled);
    heritage.sites().stream()
        .filter(site -> site.world().equals(world))
        .forEach(site -> settled.addAll(site.footprint()));
    return List.copyOf(settled);
  }

  private void addClaims(String world, List<ChunkPos> settled) {
    var worldClaims = claims.get(world);
    if (worldClaims == null) {
      return;
    }
    for (var land : worldClaims.values()) {
      settled.add(land.claim().chunk());
    }
  }

  private void addRegions(String world, List<ChunkPos> settled) {
    for (var region : workAreas.values()) {
      for (var area : region.areas().all()) {
        if (area.world().equals(world)) {
          settled.addAll(area.footprint());
        }
      }
    }
    for (var region : regions.all()) {
      for (var area : region.areas().all()) {
        if (area.world().equals(world)) {
          settled.addAll(area.footprint());
        }
      }
    }
  }

  /** Every claim {@code townId} holds. */
  public List<Claim> claimsOf(UUID townId) {
    var held = new ArrayList<Claim>();
    for (var chunk : chunksByTown.getOrDefault(townId, Set.of())) {
      held.add(claimAt(chunk).orElseThrow());
    }
    return List.copyOf(held);
  }

  /** Removes a departing member's explicit claim trust after their departure commits. */
  public void removeClaimTrust(UUID townId, UUID player) {
    for (var claim : claimsOf(townId)) {
      if (claim.trusted().contains(player)) {
        replaceClaim(claim.withTrust(player, false));
      }
    }
  }

  /** Returns {@code player}'s personal chunks in {@code townId} to the group. */
  public void releasePersonalChunks(UUID townId, UUID player) {
    for (var claim : claimsOf(townId)) {
      if (claim.resident().filter(player::equals).isPresent()) {
        replaceClaim(claim.withResident(java.util.Optional.empty()));
      }
    }
  }

  @Override
  public boolean blocksTownShare(
      UUID player,
      java.util.Collection<com.shepherdjerred.thestorm.towns.domain.land.BlockPos> blocks) {
    for (var block : blocks) {
      var claim =
          claimAt(
              com.shepherdjerred.thestorm.towns.domain.land.ChunkPos.ofBlock(
                  block.world(), block.x(), block.z()));
      if (claim.isPresent()
          && claim.get().resident().filter(resident -> !resident.equals(player)).isPresent()) {
        return true;
      }
    }
    return false;
  }

  @Override
  public TrustLevel trustOf(UUID player, Claim claim, Act act) {
    var town = towns.get(claim.townId());
    if (town == null) {
      throw new IllegalStateException("claim for unknown town " + claim.townId());
    }
    var level = ClaimTrust.withFriends(friends).trust(town, claim, player, act);
    // Guest builders stand below claim trust: a pass or an alliance only lifts an outsider to
    // guest on shared claims. A resident's chunk stays the resident's to share (claim trust).
    if (level == TrustLevel.OUTSIDER && claim.resident().isEmpty()) {
      if (guests.isGuest(player, claim.townId(), clock.instant())) {
        return TrustLevel.GUEST;
      }
      var ownTown = townOfPlayer.get(player);
      if (ownTown != null
          && !ownTown.equals(claim.townId())
          && guests.allied(ownTown, claim.townId())) {
        return TrustLevel.GUEST;
      }
    }
    return level;
  }

  /** True when {@code player} owns or assists {@code townId}. */
  @Override
  public boolean manages(UUID player, UUID townId) {
    var town = towns.get(townId);
    return town != null && town.roleOf(player).map(role -> role.manages()).orElse(false);
  }

  /**
   * The camp or town {@code player} belongs to, with lowercase role and heritage-inclusive claims.
   */
  public Optional<MemberResidency> memberResidency(UUID player) {
    var found = townOf(player);
    if (found.isEmpty()) {
      return Optional.empty();
    }
    var town = found.orElseThrow();
    var kind = town.isCamp() ? "camp" : "town";
    var role = town.roleOf(player).map(r -> r.name().toLowerCase(Locale.ROOT)).orElse("member");
    int heritageChunks =
        heritage.sites().stream()
            .filter(site -> site.activeTownId().equals(Optional.of(town.id())))
            .mapToInt(site -> site.footprint().size())
            .sum();
    int totalClaims = Math.max(0, claimCount(town.id()) + heritageChunks);
    return Optional.of(new MemberResidency(town.name(), kind, role, totalClaims));
  }

  /** The id of the town {@code player} belongs to. */
  @Override
  public Optional<UUID> townIdOf(UUID player) {
    return Optional.ofNullable(townOfPlayer.get(player));
  }

  /**
   * Replaces a town with {@code town}, its new version: its name, members and Governor level may
   * have changed. New members must not belong to another town, and a new name must be free.
   */
  public void replaceTown(Town town) {
    var old = towns.get(town.id());
    if (old == null) {
      throw new IllegalStateException("town " + town.id() + " does not exist");
    }
    var key = town.name().toLowerCase(Locale.ROOT);
    var holder = townByName.get(key);
    if (holder != null && !holder.equals(town.id())) {
      throw new IllegalStateException("a town is already named " + town.name());
    }
    for (var member : town.members().keySet()) {
      var current = townOfPlayer.get(member);
      if (current != null && !current.equals(town.id())) {
        throw new IllegalStateException(member + " already belongs to a town");
      }
    }
    townByName.remove(old.name().toLowerCase(Locale.ROOT));
    townByName.put(key, town.id());
    old.members().keySet().forEach(townOfPlayer::remove);
    town.members().keySet().forEach(member -> townOfPlayer.put(member, town.id()));
    towns.put(town.id(), town);
  }

  /** Adds a new town; its members must not belong to another town and its name must be free. */
  public void addTown(Town town) {
    if (towns.containsKey(town.id())) {
      throw new IllegalStateException("town " + town.id() + " already exists");
    }
    var key = town.name().toLowerCase(Locale.ROOT);
    if (townByName.containsKey(key)) {
      throw new IllegalStateException("a town is already named " + town.name());
    }
    for (var member : town.members().keySet()) {
      if (townOfPlayer.containsKey(member)) {
        throw new IllegalStateException(member + " already belongs to a town");
      }
    }
    towns.put(town.id(), town);
    townByName.put(key, town.id());
    town.members().keySet().forEach(member -> townOfPlayer.put(member, town.id()));
  }

  /** Removes a town and every claim it holds; returns those claims. */
  public List<Claim> removeTown(UUID townId) {
    var town = towns.remove(townId);
    if (town == null) {
      return List.of();
    }
    townByName.remove(town.name().toLowerCase(Locale.ROOT));
    town.members().keySet().forEach(townOfPlayer::remove);
    guests.forgetTown(townId);
    var held = claimsOf(townId);
    held.forEach(claim -> removeClaim(claim.chunk()));
    return held;
  }

  /** Adds a claim on a free chunk for an existing town. */
  public void addClaim(Claim claim) {
    if (!towns.containsKey(claim.townId())) {
      throw new IllegalStateException("claim " + claim.chunk() + " for unknown town");
    }
    var worldClaims =
        claims.computeIfAbsent(claim.chunk().world(), world -> new Long2ObjectOpenHashMap<>());
    var key = claim.chunk().key();
    if (worldClaims.containsKey(key)) {
      throw new IllegalStateException("chunk " + claim.chunk() + " is already claimed");
    }
    worldClaims.put(key, new Land.TownLand(claim));
    chunksByTown.computeIfAbsent(claim.townId(), town -> new HashSet<>()).add(claim.chunk());
  }

  /** Replaces an existing claim with the same chunk and town, for flag and trust changes. */
  public void replaceClaim(Claim claim) {
    var current = claimAt(claim.chunk());
    if (current.isEmpty() || !current.get().townId().equals(claim.townId())) {
      throw new IllegalStateException("no claim by that town at " + claim.chunk());
    }
    claims
        .computeIfAbsent(claim.chunk().world(), world -> new Long2ObjectOpenHashMap<>())
        .put(claim.chunk().key(), new Land.TownLand(claim));
  }

  /** Removes the claim on {@code chunk}, if any; returns it. */
  public Optional<Claim> removeClaim(ChunkPos chunk) {
    var worldClaims = claims.get(chunk.world());
    if (worldClaims == null) {
      return Optional.empty();
    }
    var removed = worldClaims.remove(chunk.key());
    if (removed == null) {
      return Optional.empty();
    }
    var town = removed.claim().townId();
    var held = chunksByTown.get(town);
    if (held != null) {
      held.remove(chunk);
      if (held.isEmpty()) {
        chunksByTown.remove(town);
      }
    }
    return Optional.of(removed.claim());
  }

  /** Main-thread residency summary for sibling modules without exposing domain types. */
  public record MemberResidency(String name, String kind, String role, int totalClaims) {}
}
