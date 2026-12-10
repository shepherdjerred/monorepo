package com.shepherdjerred.thestorm.core.world;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import org.bukkit.World;
import org.bukkit.entity.Player;

/**
 * The way out of a sealed world. A module that seals a world a player chose to enter, such as
 * Creative, registers how to leave it; {@code /spawn} then takes that exit instead of refusing, and
 * other refused teleports point the player at it.
 *
 * <p>Published by the plugin as a core service, so the module that owns the world and the modules
 * that offer the exit need not know each other. Keyed by world name, like {@link SealedWorlds}.
 * Registration is safe from any thread; {@link Exit#leave} runs on the caller's thread, which for
 * every command and listener is the main thread.
 */
public final class WorldExits {

  /** How a player leaves one world. */
  public interface Exit {

    /** Takes {@code player} out of the world, or tells them why not. Main thread only. */
    void leave(Player player);

    /** One sentence naming the way out, appended to a refused teleport. */
    Component hint();
  }

  private final Map<String, Exit> exits = new ConcurrentHashMap<>();

  /**
   * Registers the exit of the world named {@code worldName}. A world has at most one exit; a second
   * registration is a wiring bug and throws.
   */
  public void register(String worldName, Exit exit) {
    var previous = exits.putIfAbsent(worldName, exit);
    if (previous != null) {
      throw new IllegalStateException("World " + worldName + " already has an exit");
    }
  }

  /** Removes the exit of {@code worldName}; a world without one is left alone. */
  public void unregister(String worldName) {
    exits.remove(worldName);
  }

  /** The exit of {@code world}, if its owner registered one. */
  public Optional<Exit> exitFor(World world) {
    return Optional.ofNullable(exits.get(world.getName()));
  }
}
