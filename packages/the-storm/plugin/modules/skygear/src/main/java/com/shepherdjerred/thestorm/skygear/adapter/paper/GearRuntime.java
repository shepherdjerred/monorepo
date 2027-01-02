package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.skygear.domain.Cell;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import com.shepherdjerred.thestorm.skygear.domain.Vec;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;

/** What every movement item shares: the server, the numbers, where items work, and talking. */
final class GearRuntime {

  /** The server side of things. */
  record Host(Server server, Scheduler scheduler, InstantSource time, ComponentLogger logger) {}

  /**
   * Where items work.
   *
   * @param inArena whether a player is in a match or duel
   * @param landmark whether a place is a protected Skylands landmark, which a hook may hold on to
   */
  record Land(
      Protection protection,
      SealedWorlds sealed,
      Predicate<UUID> inArena,
      Predicate<Location> landmark) {}

  private final Host host;
  private final Land land;
  private final GearConfig config;
  private final ActionBarChannel bars;

  GearRuntime(Host host, Land land, GearConfig config, ActionBarChannel bars) {
    this.host = host;
    this.land = land;
    this.config = config;
    this.bars = bars;
  }

  GearConfig config() {
    return config;
  }

  Server server() {
    return host.server();
  }

  Scheduler scheduler() {
    return host.scheduler();
  }

  Instant now() {
    return host.time().instant();
  }

  /** Logs {@code failure} when there is one; for writes nobody waits for. */
  void report(@Nullable Throwable failure) {
    if (failure != null) {
      host.logger().error("Could not save Skylands item data", failure);
    }
  }

  /** Whether movement items work for {@code player} where they are. */
  boolean works(Player player) {
    return Humans.isHuman(player)
        && player.getGameMode() == GameMode.SURVIVAL
        && !land.sealed().isSealed(player.getWorld())
        && !land.inArena().test(player.getUniqueId());
  }

  boolean inSkylands(World world) {
    return world.getName().equals(config.skylands().world());
  }

  /** Why {@code player} may not build at {@code at}. */
  Optional<Component> buildRefusal(Player player, Location at) {
    if (land.protection().isPreserved(at)) {
      return Optional.of(Component.text(SkygearCopy.refusedHere()));
    }
    return land.protection().check(player.getUniqueId(), ProtectedAction.BUILD, at)
            instanceof Decision.Denied(var reason)
        ? Optional.of(reason)
        : Optional.empty();
  }

  /** Why {@code player} may not hook the block at {@code at}. */
  Optional<Component> hookRefusal(Player player, Location at) {
    return land.landmark().test(at) ? Optional.empty() : buildRefusal(player, at);
  }

  /** Whether the land's own rules let {@code player} break a block at {@code at}. */
  boolean mayBreak(Player player, Location at) {
    return land.protection().check(player.getUniqueId(), ProtectedAction.BREAK, at).isAllowed();
  }

  /** A short refusal above the hotbar. */
  void refuse(Player player, Component why) {
    bars.show(player, Source.ABILITY, why.colorIfAbsent(NamedTextColor.RED));
  }

  void refuse(Player player, String why) {
    refuse(player, Component.text(why));
  }

  /** Tells {@code player} how long until an item is ready again. */
  void refuse(Player player, Duration left) {
    refuse(player, SkygearCopy.refusedRecharging(left.plusMillis(999).toSeconds()));
  }

  /** A short confirmation above the hotbar. */
  void bar(Player player, String message) {
    bars.show(player, Source.ABILITY, Component.text(message, NamedTextColor.GREEN));
  }

  static void tell(Player player, String message) {
    player.sendMessage(HouseStyle.info(SkygearCopy.label(), Component.text(message)));
  }

  static Location at(Player player) {
    // Entity's location, not OfflinePlayer's nullable one: an online player is always somewhere.
    Entity entity = player;
    return entity.getLocation();
  }

  static boolean onGround(Player player) {
    Entity entity = player;
    return entity.isOnGround();
  }

  static Cell cell(Block block) {
    return new Cell(block.getX(), block.getY(), block.getZ());
  }

  static Block block(World world, Cell at) {
    return world.getBlockAt(at.x(), at.y(), at.z());
  }

  static Vec vec(Location at) {
    return new Vec(at.getX(), at.getY(), at.getZ());
  }

  static Vector vector(Vec vec) {
    return new Vector(vec.x(), vec.y(), vec.z());
  }

  static int ticks(Duration duration) {
    return Math.toIntExact(duration.toMillis() / 50);
  }

  BlockData data(String state) {
    return host.server().createBlockData(state);
  }

  static NamespacedKey key(String name) {
    return new NamespacedKey("thestorm", name);
  }
}
