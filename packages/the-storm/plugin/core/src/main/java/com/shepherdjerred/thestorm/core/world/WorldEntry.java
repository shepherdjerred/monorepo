package com.shepherdjerred.thestorm.core.world;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * Which players may be in which worlds. A module that owns a world restricts it here; travel
 * features ask before a trip, and the owning module's listener stops every other way in. A world
 * nobody restricted admits everyone.
 *
 * <p>Published by the plugin as a core service. Safe from any thread, because a login is decided
 * off the main thread.
 */
public final class WorldEntry {

  /**
   * Somebody who wants to be in a world.
   *
   * @param id what the server records about a player is filed under this
   * @param name what an operator's list holds
   */
  public record Visitor(UUID id, String name) {}

  /** One world's rule. */
  @FunctionalInterface
  public interface Rule {
    /** Why {@code visitor} may not be in this world, or empty to admit them. */
    Optional<Refusal> refusal(Visitor visitor);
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

  /** Why {@code player} may not be in {@code world}, or empty. */
  public Optional<Refusal> refusal(Player player, String world) {
    return refusal(new Visitor(player.getUniqueId(), player.getName()), world);
  }

  /** Why {@code visitor}, who may not have joined yet, may not be in {@code world}, or empty. */
  public Optional<Refusal> refusal(Visitor visitor, String world) {
    var rule = rules.get(world);
    return rule == null ? Optional.empty() : rule.refusal(visitor);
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
