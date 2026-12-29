package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import com.shepherdjerred.thestorm.towns.domain.parcel.ProtectedParcel;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/**
 * Resolve scope on the main thread from claims and recorded block shapes, without loading chunks.
 */
record LockArea(Kind kind, BlockPos center, int radius, boolean chests) {
  enum Kind {
    HERE,
    RADIUS,
    TOWN,
    HOMES,
    EVERYWHERE
  }

  static LockArea here(Player player) {
    return new LockArea(
        Kind.HERE,
        LockGuard.position(java.util.Objects.requireNonNull(player.getLocation()).getBlock()),
        0,
        false);
  }

  static Optional<LockArea> parse(BlockPos center, String query) {
    var words = new java.util.ArrayDeque<>(java.util.List.of(query.trim().split("\\s+")));
    var chests = "chests".equals(words.peekLast());
    if (chests) words.removeLast();
    var radius = 0;
    var kind =
        switch (words.isEmpty() ? "" : words.removeFirst()) {
          case "", "here" -> Kind.HERE;
          case "homes" -> Kind.HOMES;
          case "town" -> Kind.TOWN;
          case "everywhere" -> Kind.EVERYWHERE;
          case "radius" -> Kind.RADIUS;
          default -> null;
        };
    if (kind == Kind.RADIUS) {
      if (words.isEmpty() || !words.getFirst().matches("[1-9][0-9]?")) return Optional.empty();
      radius = Integer.parseInt(words.removeFirst());
    }
    return kind == null || !words.isEmpty()
        ? Optional.empty()
        : Optional.of(new LockArea(kind, center, radius, chests));
  }

  String label() {
    return switch (kind) {
      case HERE -> TownsCopy.workshopHere();
      case RADIUS -> TownsCopy.workshopNearby(radius);
      case TOWN -> TownsCopy.workshopTownArea();
      case HOMES -> TownsCopy.workshopHomes();
      case EVERYWHERE -> TownsCopy.workshopEverywhere();
    };
  }

  boolean contains(TownsState towns, UUID actor, Lock lock) {
    return lock.blocks().stream().anyMatch(pos -> contains(towns, actor, pos));
  }

  private boolean contains(TownsState towns, UUID actor, BlockPos pos) {
    return switch (kind) {
      case EVERYWHERE -> true;
      case HERE -> center.chunk().equals(pos.chunk());
      case RADIUS ->
          center.world().equals(pos.world())
              && square(center.x() - pos.x())
                      + square(center.y() - pos.y())
                      + square(center.z() - pos.z())
                  <= square(radius);
      case HOMES, TOWN ->
          towns
              .claimAt(center.chunk())
              .flatMap(here ->
                  towns
                      .claimAt(pos.chunk())
                      .filter(there -> there.townId().equals(here.townId()))
                      .filter(there ->
                          kind == Kind.TOWN || there.resident().filter(actor::equals).isPresent()))
              .isPresent();
    };
  }

  private static long square(long value) {
    return value * value;
  }

  static boolean available(Server server, TownsState towns, LockGuard guard, Lock lock) {
    for (var pos : lock.blocks()) {
      var world = server.getWorld(pos.world());
      if (world == null || guard.isSealed(world)) return false;
      var land = towns.landAt(pos.world(), pos.x(), pos.y(), pos.z());
      if (land instanceof Land.WorkLand
          || (land.underlyingLand() instanceof Land.ParcelLand(var parcel)
              && parcel.phase() != ProtectedParcel.Phase.ACTIVE)) return false;
    }
    return true;
  }

  static LockSharing.Shape shape(Server server, Lock lock) {
    if (lock.sharing().shape() != LockSharing.Shape.UNKNOWN) return lock.sharing().shape();
    for (var pos : lock.blocks()) {
      var world = server.getWorld(pos.world());
      if (world != null && world.isChunkLoaded(pos.chunk().x(), pos.chunk().z())) {
        return LockPlacement.shape(world.getBlockAt(pos.x(), pos.y(), pos.z()).getType());
      }
    }
    return LockSharing.Shape.UNKNOWN;
  }
}
