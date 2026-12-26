package com.shepherdjerred.thestorm.core.players;

import java.util.List;
import java.util.Optional;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

/** Display names of NPC bodies, supplied by the modules that own them. */
public final class NpcNames {
  private final List<Function<Entity, Optional<Component>>> sources = new CopyOnWriteArrayList<>();

  /** Adds a lookup that answers only for its own module's bodies. */
  public void register(Function<Entity, Optional<Component>> source) {
    sources.add(source);
  }

  /** {@code entity}'s name if it is an NPC. One no module claims keeps its own entity name. */
  public Optional<Component> nameOf(Entity entity) {
    for (var source : sources) {
      var name = source.apply(entity);
      if (name.isPresent()) {
        return name;
      }
    }
    return isNpc(entity) ? Optional.of(entity.name()) : Optional.empty();
  }

  /** Whether {@code entity} is a Citizens body of any type. */
  public static boolean isNpc(Entity entity) {
    return entity instanceof Player player ? !Humans.isHuman(player) : entity.hasMetadata("NPC");
  }
}
