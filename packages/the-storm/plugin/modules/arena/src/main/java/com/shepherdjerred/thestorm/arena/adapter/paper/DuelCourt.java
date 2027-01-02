package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport;
import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.domain.geometry.Cuboid;
import com.shepherdjerred.thestorm.towns.app.ArenaRegions;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;

/** The fighting floor is inset from the protected stockade and its spectator apron. */
final class DuelCourt {
  record Site(String id, int width, int depth) {}

  private static final List<Site> SITES =
      List.of(
          new Site("the-pit", 17, 15),
          new Site("copper-gulch", 31, 23),
          new Site("fort-ember", 45, 35));
  private static final int MARGIN = 5;

  private final String id;
  private final ArenaRegions regions;
  private final World world;
  private final BlockPos center;
  private final Cuboid floor;
  private final Cuboid viewingArea;
  private final ArenaPreloader preloader;
  private final int spawnX;
  private final int standZ;

  static List<Site> sites() {
    return SITES;
  }

  DuelCourt(Site site, ArenaRegions regions, PaperContext context, ChunkKeeper chunks) {
    id = site.id();
    this.regions = regions;
    var bounds = regions.require(id);
    var loaded = context.server().getWorld(bounds.world());
    var x = site.width() / 2;
    var z = site.depth() / 2;
    if (loaded == null
        || bounds.max().x() - bounds.min().x() != 2 * (x + MARGIN)
        || bounds.max().z() - bounds.min().z() != 2 * (z + MARGIN)
        || bounds.max().y() - bounds.min().y() != 28) {
      throw new IllegalStateException("Invalid duel site " + id + ": " + bounds);
    }
    world = loaded;
    var min = bounds.min();
    center = new BlockPos(min.x() + x + MARGIN, min.y() + 6, min.z() + z + MARGIN);
    spawnX = x - 3;
    standZ = z + 2;
    floor = new Cuboid(at(-x, 1, -z), at(x, 22, z));
    var max = bounds.max();
    viewingArea =
        new Cuboid(
            new BlockPos(min.x(), min.y(), min.z()), new BlockPos(max.x(), max.y(), max.z()));
    var area = new Cuboid(at(-x - 1, 0, -standZ - 1), at(x + 1, 9, standZ + 1));
    preloader = new ArenaPreloader(new ArenaPreloader.Site(id, area), world, context, chunks);
  }

  String id() {
    return id;
  }

  void bind(Duels duels) {
    regions.bind(id, duels::canHit, duels::fighting);
  }

  void unbind() {
    regions.unbind(id);
  }

  private BlockPos at(int x, int y, int z) {
    return new BlockPos(center.x() + x, center.y() + y, center.z() + z);
  }

  DuelReport.Point point(Location at) {
    return new DuelReport.Point(
        at.getBlockX() - center.x(), at.getBlockY() - center.y(), at.getBlockZ() - center.z());
  }

  boolean contains(Location location) {
    return world.equals(location.getWorld()) && floor.contains(Places.point(location));
  }

  boolean viewingArea(Location location) {
    return world.equals(location.getWorld()) && viewingArea.contains(Places.point(location));
  }

  Location spectatorSeat() {
    return stand(Places.location(world, center.center()));
  }

  void clearAmbientEnemies() {
    var min = viewingArea.min();
    var max = viewingArea.max();
    var height = (max.y() - min.y() + 1) / 2.0;
    var middle = Places.location(world, viewingArea.floorCenter()).add(0, height, 0);
    for (var entity :
        world.getNearbyEntities(
            middle, (max.x() - min.x() + 1) / 2.0, height, (max.z() - min.z() + 1) / 2.0)) {
      if (ambientEnemy(entity) && viewingArea(entity.getLocation())) entity.remove();
    }
  }

  private static final org.bukkit.NamespacedKey LEVEL =
      new org.bukkit.NamespacedKey("thestorm", "mob_level");

  static boolean ambientEnemy(org.bukkit.entity.Entity entity) {
    // Storm's level plate leaves natural despawning enabled. A name tag sets persistence.
    return entity instanceof org.bukkit.entity.Mob mob
        && !mob.isPersistenceRequired()
        && !mob.hasMetadata("NPC")
        && !(mob instanceof org.bukkit.entity.Tameable tame && tame.isTamed())
        && !mob.isLeashed()
        && mob.getPassengers().isEmpty()
        && (mob.customName() == null
            || mob.getPersistentDataContainer()
                .has(LEVEL, org.bukkit.persistence.PersistentDataType.INTEGER));
  }

  CompletableFuture<Void> load() {
    return preloader.startupPreload(false);
  }

  void release() {
    preloader.cancel();
  }

  /** Deployment of the plugin alone must never send fighters onto unbuilt or occupied terrain. */
  boolean available() {
    if (Places.block(world, center).getType() != Material.GOLD_BLOCK
        || world.getPlayers().stream()
            .anyMatch(player ->
                player.getGameMode() != org.bukkit.GameMode.SPECTATOR
                    && contains(Places.at(player)))) {
      return false;
    }
    for (var z : List.of(-3, 0, 3)) {
      if (!pad(-spawnX, z, Material.RED_CONCRETE) || !pad(spawnX, z, Material.BLUE_CONCRETE)) {
        return false;
      }
    }
    for (var seat : List.of(-6, 6)) {
      for (var z : List.of(-standZ, standZ)) {
        if (!pad(seat, z, 5, Material.DARK_OAK_LOG)) return false;
      }
    }
    return true;
  }

  private boolean pad(int x, int z, Material color) {
    return pad(x, z, 0, color);
  }

  private boolean pad(int x, int z, int y, Material color) {
    return Places.block(world, at(x, y, z)).getType() == color
        && Places.block(world, at(x, y + 1, z)).getType().isAir()
        && Places.block(world, at(x, y + 2, z)).getType().isAir();
  }

  Location stand(Location spawn) {
    var x = spawn.getBlockX() < center.x() ? -6 : 6;
    var z = spawn.getBlockZ() < center.z() ? -standZ : standZ;
    var location = Places.location(world, at(x, 6, z).center());
    location.setDirection(Places.location(world, center.center()).subtract(location).toVector());
    return location;
  }

  Location spawn(Duel duel, UUID id) {
    var roster = duel.players();
    var team = roster.get(id);
    var west = team == Duel.Team.RED;
    var z = 0;
    if (duel.size() == Duel.Size.TWO) {
      var first =
          roster.entrySet().stream()
              .filter(entry -> entry.getValue() == team)
              .findFirst()
              .orElseThrow()
              .getKey();
      z = first.equals(id) ? -3 : 3;
    }
    var location = Places.location(world, at(west ? -spawnX : spawnX, 1, z).center());
    location.setYaw(west ? -90 : 90);
    return location;
  }
}
