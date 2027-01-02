package com.shepherdjerred.thestorm.e2e;

import io.papermc.paper.command.brigadier.BasicCommand;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * What a Mineflayer player cannot do for itself: start to glide, because its glide packet is
 * refused by this server version, and find where the generator put a kind of block.
 */
record SkygearFixtures(JavaPlugin plugin) implements BasicCommand {

  private static final int MOST = 30;

  void register() {
    plugin
        .getLifecycleManager()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> event.registrar().register("storm-fixture-skygear", this));
  }

  @Override
  public void execute(CommandSourceStack source, String[] args) {
    var sender = source.getSender();
    if (!(sender instanceof ConsoleCommandSender)
        && !(sender instanceof RemoteConsoleCommandSender)) {
      throw new IllegalArgumentException("Skylands fixtures require the disposable console");
    }
    if (args.length == 2 && "glide".equals(args[0])) {
      var player =
          Objects.requireNonNull(
              plugin.getServer().getPlayerExact(args[1]), "the gliding player is offline");
      player.setGliding(true);
      sender.sendPlainMessage("Gliding: " + player.isGliding());
    } else if (args.length == 6 && "find".equals(args[0])) {
      var world =
          Objects.requireNonNull(plugin.getServer().getWorld(args[1]), "the world is not loaded");
      var material = Objects.requireNonNull(Material.matchMaterial(args[2]), "no such block");
      sender.sendPlainMessage(
          "Found: "
              + String.join(
                  ";",
                  find(
                      world,
                      material,
                      new Chunks(
                          Integer.parseInt(args[3]),
                          Integer.parseInt(args[4]),
                          Integer.parseInt(args[5])))));
    } else {
      throw new IllegalArgumentException(
          "Use storm-fixture-skygear glide <player> or find <world> <block> <chunkX> <chunkZ>"
              + " <radius>");
    }
  }

  private record Chunks(int x, int z, int radius) {}

  /** The first blocks of {@code material} the generator put in {@code chunks}, one per chunk. */
  private static List<String> find(World world, Material material, Chunks chunks) {
    var found = new ArrayList<String>();
    for (var x = chunks.x() - chunks.radius(); x <= chunks.x() + chunks.radius(); x++) {
      for (var z = chunks.z() - chunks.radius(); z <= chunks.z() + chunks.radius(); z++) {
        if (found.size() < MOST) {
          first(world, material, x, z).ifPresent(found::add);
        }
      }
    }
    return found;
  }

  private static Optional<String> first(World world, Material material, int chunkX, int chunkZ) {
    var chunk = world.getChunkAt(chunkX, chunkZ).getChunkSnapshot();
    for (var y = world.getMinHeight(); y < world.getMaxHeight(); y++) {
      for (var at = 0; at < 256; at++) {
        if (chunk.getBlockType(at % 16, y, at / 16) == material) {
          return Optional.of((chunkX * 16 + at % 16) + "," + y + "," + (chunkZ * 16 + at / 16));
        }
      }
    }
    return Optional.empty();
  }
}
