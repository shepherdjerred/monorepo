package com.shepherdjerred.thestorm.core.world;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;

/**
 * Which players may be in which worlds. A module that owns a world restricts it here; travel
 * features ask before a trip, and the owning module's listener stops every other way in. A world
 * nobody restricted admits everyone.
 *
 * <p>Published by the plugin as a core service. Safe from any thread, because a login is decided
 * off the main thread.
 */
public final class WorldEntry {

  /** One world's rule. Players are named, because that is what an operator's list holds. */
  @FunctionalInterface
  public interface Rule {
    /** Why the player named {@code player} may not be in this world, or empty to admit them. */
    Optional<Refusal> refusal(String player);

    /** Whether the world has opened to players at large, even if each still has to earn entry. */
    default boolean open() {
      return false;
    }
  }

  /**
   * Why a player is refused.
   *
   * @param message what to tell the player
   * @param settled false while the answer is only missing: entry is refused, but a player already
   *     inside is left alone
   */
  public record Refusal(Component message, boolean settled) {}

  private final Map<String, Rule> rules = new ConcurrentHashMap<>();
  private final AtomicReference<Supplier<Optional<Location>>> refuge =
      new AtomicReference<>(Optional::empty);

  /** Puts {@code rule} on the world named {@code world}. A world has one rule. */
  public void restrict(String world, Rule rule) {
    if (rules.putIfAbsent(world, rule) != null) {
      throw new IllegalStateException("world entry is already restricted: " + world);
    }
  }

  /** Why the player named {@code player} may not be in {@code world}, or empty. */
  public Optional<Refusal> refusal(String player, String world) {
    var rule = rules.get(world);
    return rule == null ? Optional.empty() : rule.refusal(player);
  }

  /**
   * Whether the world named {@code world} has opened to players at large. A refused player can earn
   * entry to an open world, but can only wait for one that is not open.
   */
  public boolean open(String world) {
    var rule = rules.get(world);
    return rule == null || rule.open();
  }

  /** Declares where players who may not stay in a world are sent. */
  public void sendTo(Supplier<Optional<Location>> destination) {
    refuge.set(destination);
  }

  /** Where a refused player goes instead; empty until a module has declared it. */
  public Optional<Location> refuge() {
    return refuge.get().get();
  }
}
