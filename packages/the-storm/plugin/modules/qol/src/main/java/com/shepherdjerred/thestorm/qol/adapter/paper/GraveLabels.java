package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import com.shepherdjerred.thestorm.qol.app.GraveLabelRollout;
import com.shepherdjerred.thestorm.qol.app.GraveRegistry;
import com.shepherdjerred.thestorm.qol.domain.grave.Grave;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveContents;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveLabel;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePolicy;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Chunk;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.TextDisplay;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Floating labels above grave heads: one text display per standing grave, saying whose it is and
 * who may open it for how long. They are projections, never saved with the world: the grave
 * lifecycle makes, refreshes and removes them, and a chunk load cleans up any it no longer owns.
 *
 * <p>The {@code the-storm-grave-labels-enabled} rollout is evaluated at start and again, at most
 * once a minute, when something happens to a grave. Turning it off removes every label. A Flags
 * outage that the rollout reports instead of answering leaves them as they are. Main thread only.
 */
final class GraveLabels {

  /** The grave id on a label (string). */
  static final NamespacedKey KEY = new NamespacedKey("thestorm", "grave_label");

  /** How far above the head's block the label's bottom line floats. */
  private static final double HEIGHT = 0.9;

  private static final Duration RECHECK = Duration.ofMinutes(1);

  private final QolRuntime runtime;
  private final GraveRegistry registry;
  private final GravePolicy policy;
  private final GraveLabelRollout rollout;
  private final Map<UUID, TextDisplay> shown = new HashMap<>();
  private boolean enabled;
  private boolean checking;
  private @Nullable Instant checkedAt;
  private boolean stopped;

  GraveLabels(
      QolRuntime runtime, GraveRegistry registry, GravePolicy policy, GraveLabelRollout rollout) {
    this.runtime = runtime;
    this.registry = registry;
    this.policy = policy;
    this.rollout = rollout;
  }

  /** The grave a label belongs to, if {@code entity} is one. */
  static Optional<UUID> graveOf(Entity entity) {
    if (!(entity instanceof TextDisplay)) {
      return Optional.empty();
    }
    var id = entity.getPersistentDataContainer().get(KEY, PersistentDataType.STRING);
    return id == null ? Optional.empty() : Optional.of(UUID.fromString(id));
  }

  /** Evaluates the rollout now. */
  void start() {
    check();
  }

  /** Removes every label and stops evaluating the rollout. */
  void stop() {
    stopped = true;
    enabled = false;
    shown.values().forEach(Entity::remove);
    shown.clear();
  }

  /**
   * Shows or refreshes the label of {@code contents} if its head stands in a loaded chunk; an
   * emptied grave, or one whose head is gone, loses its label instead.
   */
  void show(GraveContents contents) {
    recheck();
    if (!enabled) {
      return;
    }
    var grave = contents.grave();
    if (!Blocks.isLoaded(runtime.server(), grave.pos())) {
      return;
    }
    var block = Blocks.block(runtime.server(), grave.pos()).orElseThrow();
    if (contents.isEmpty() || GraveBlocks.idAt(block).filter(grave.id()::equals).isEmpty()) {
      hide(grave);
      return;
    }
    var text = text(GraveLabel.of(grave, policy, runtime.time().instant()));
    var existing = shown.get(grave.id());
    if (existing != null && existing.isValid()) {
      if (!text.equals(existing.text())) {
        existing.text(text);
      }
      return;
    }
    shown.put(grave.id(), spawn(block, grave, text));
  }

  /** Removes {@code grave}'s label. */
  void hide(Grave grave) {
    var display = shown.remove(grave.id());
    if (display != null) {
      display.remove();
    }
    if (Blocks.isLoaded(runtime.server(), grave.pos())) {
      var block = Blocks.block(runtime.server(), grave.pos()).orElseThrow();
      for (var entity : block.getChunk().getEntities()) {
        if (graveOf(entity).filter(grave.id()::equals).isPresent()) {
          entity.remove();
        }
      }
    }
  }

  /** Removes an account's projections before its graves leave the registry. */
  void hideOwner(UUID owner) {
    registry.ownedBy(owner).forEach(this::hide);
  }

  /** Removes a leftover head's label even after its registry entry is gone. */
  void hide(UUID id, Chunk chunk) {
    var display = shown.remove(id);
    if (display != null) display.remove();
    for (var entity : chunk.getEntities()) {
      if (graveOf(entity).filter(id::equals).isPresent()) entity.remove();
    }
  }

  /** Removes labels in {@code chunk} that no standing grave owns. */
  void reconcile(Chunk chunk) {
    recheck();
    removeStray(List.of(chunk.getEntities()));
  }

  /** Removes every label in the loaded worlds that no standing grave owns. */
  void sweep() {
    for (var world : runtime.server().getWorlds()) {
      removeStray(List.copyOf(world.getEntitiesByClass(TextDisplay.class)));
    }
  }

  private void removeStray(List<? extends Entity> entities) {
    for (var entity : entities) {
      graveOf(entity)
          .ifPresent(id -> {
            if (!enabled || registry.get(id).isEmpty() || !entity.equals(shown.get(id))) {
              shown.remove(id, entity);
              entity.remove();
            }
          });
    }
  }

  private void recheck() {
    if (stopped || checking) {
      return;
    }
    var now = runtime.time().instant();
    if (checkedAt != null && Duration.between(checkedAt, now).compareTo(RECHECK) < 0) {
      return;
    }
    check();
  }

  /** A Flags outage keeps the labels as they are; any other failure is a broken contract. */
  private void check() {
    checking = true;
    checkedAt = runtime.time().instant();
    var _ =
        rollout
            .enabled()
            .whenCompleteAsync(
                (value, failure) -> {
                  checking = false;
                  if (failure == null) {
                    try {
                      apply(value);
                    } catch (RuntimeException e) {
                      runtime.report("applying the grave label rollout", e);
                    }
                  } else if (FlagProviderUnavailableException.unwrap(failure)
                      instanceof FlagProviderUnavailableException) {
                    runtime
                        .logger()
                        .warn(
                            "Grave labels stay {}: the flag provider is unavailable",
                            enabled ? "on" : "off");
                  } else {
                    runtime.report("evaluating the grave label rollout", failure);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void apply(boolean value) {
    if (stopped || value == enabled) {
      return;
    }
    enabled = value;
    if (enabled) {
      registry.all().forEach(this::show);
      runtime.logger().info("Grave labels are on");
    } else {
      shown.values().forEach(Entity::remove);
      shown.clear();
      sweep();
      runtime.logger().info("Grave labels are off");
    }
  }

  private static Component text(GraveLabel label) {
    var color =
        switch (label.state()) {
          case LOCKED -> NamedTextColor.GOLD;
          case OPEN -> NamedTextColor.GREEN;
          case EXPIRED -> NamedTextColor.GRAY;
        };
    return Component.text(label.title(), NamedTextColor.WHITE)
        .append(Component.newline())
        .append(Component.text(label.status(), color));
  }

  private static TextDisplay spawn(Block block, Grave grave, Component text) {
    var at = block.getLocation().add(0.5, HEIGHT, 0.5);
    return block
        .getWorld()
        .spawn(
            at,
            TextDisplay.class,
            display -> {
              display.text(text);
              display.setBillboard(Display.Billboard.CENTER);
              display.setPersistent(false);
              display
                  .getPersistentDataContainer()
                  .set(KEY, PersistentDataType.STRING, grave.id().toString());
            });
  }
}
