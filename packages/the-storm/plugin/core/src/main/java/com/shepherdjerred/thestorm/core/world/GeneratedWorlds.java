package com.shepherdjerred.thestorm.core.world;

import com.shepherdjerred.thestorm.core.module.Services;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The worlds a module generates itself. Such a world can be replaced between two starts, and its
 * owner may fail to load it, which closes that world but not the server. Modules that name a world
 * in their configuration ask here before treating a missing one as a deployment error, and clear
 * what they saved about a world that has since been replaced.
 *
 * <p>Published by the plugin as a core service. Safe from any thread.
 */
public final class GeneratedWorlds {

  /**
   * Which making of a world is loaded.
   *
   * @param id changes whenever the world is replaced
   * @param original whether the world is the one that stood before replacements were recorded, so
   *     that everything saved about it is still true
   * @param world the id Paper gave the loaded world; a replacement gets another
   */
  public record Generation(String id, boolean original, UUID world) {}

  private final Map<String, Generation> loaded = new ConcurrentHashMap<>();
  private final Set<String> missing = ConcurrentHashMap.newKeySet();

  /** The published service, or an empty one where no module generates worlds. */
  public static GeneratedWorlds from(Services services) {
    return services.find(GeneratedWorlds.class).orElseGet(GeneratedWorlds::new);
  }

  /** Declares that the world named {@code world} is loaded. */
  public void loaded(String world, Generation generation) {
    loaded.put(world, generation);
  }

  /** Declares that the world named {@code world} could not be loaded and stays closed. */
  public void missing(String world) {
    missing.add(world);
  }

  /** Whether the world named {@code world} stays closed until the next start. */
  public boolean isMissing(String world) {
    return missing.contains(world);
  }

  /** The loaded generation of {@code world}; empty when nobody generates it or it is missing. */
  public Optional<Generation> generation(String world) {
    return Optional.ofNullable(loaded.get(world));
  }

  /**
   * Whether {@code world} took the place of an earlier world of the same name. Positions from
   * before then may still turn up, for example in the saved data of players who have been away.
   */
  public boolean isReplacement(String world) {
    return generation(world).filter(generation -> !generation.original()).isPresent();
  }

  /** Every loaded generated world by name. */
  public Map<String, Generation> loaded() {
    return Map.copyOf(loaded);
  }
}
