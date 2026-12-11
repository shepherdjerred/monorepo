package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingCategory;
import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingShortcut;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.slf4j.Logger;

/**
 * The settings one player may see, read and change through the shared registry. The command and the
 * menu both change values here, one change per player at a time. Main thread only.
 */
final class PlayerSettings {

  static final String LABEL = SettingsCopy.label();

  private final SettingsRegistry registry;
  private final Logger logger;
  private final Set<UUID> saving = new HashSet<>();

  PlayerSettings(SettingsRegistry registry, Logger logger) {
    this.registry = registry;
    this.logger = logger;
  }

  /** The enabled settings {@code player} has permission for, in catalog order. */
  List<SettingDefinition> visible(Player player) {
    return registry.active().settings().stream()
        .filter(setting -> permitted(player, setting))
        .toList();
  }

  private static boolean permitted(Player player, SettingDefinition setting) {
    return player.hasPermission(SettingsCommand.PERMISSION)
        && setting.permission().map(player::hasPermission).orElse(true);
  }

  /** The visible setting with {@code key}. */
  Optional<SettingDefinition> visible(Player player, String key) {
    return visible(player).stream().filter(setting -> setting.key().equals(key)).findFirst();
  }

  /** The categories with at least one setting {@code player} can see. */
  List<SettingCategory> categories(Player player) {
    var shown = visible(player);
    return registry.active().categories().stream()
        .filter(category -> shown.stream().anyMatch(s -> s.category().equals(category.id())))
        .toList();
  }

  /** The visible settings in {@code category}. */
  List<SettingDefinition> in(Player player, SettingCategory category) {
    return visible(player).stream()
        .filter(setting -> setting.category().equals(category.id()))
        .toList();
  }

  List<SettingShortcut> shortcuts() {
    return registry.active().shortcuts();
  }

  List<String> suggestions(Player player, SettingDefinition setting) {
    return registry.suggestions(player.getUniqueId(), setting.key());
  }

  Optional<SettingValue> next(Player player, SettingDefinition setting, SettingValue current) {
    return registry.next(player.getUniqueId(), setting.key(), current);
  }

  /** Every state of {@code settings} for {@code player}, keyed and ordered like the list. */
  CompletableFuture<Map<SettingDefinition, SettingState>> read(
      Player player, List<SettingDefinition> settings) {
    var reads = new LinkedHashMap<SettingDefinition, CompletableFuture<SettingState>>();
    settings.forEach(
        setting -> reads.put(setting, registry.get(player.getUniqueId(), setting.key())));
    return CompletableFuture.allOf(reads.values().toArray(CompletableFuture[]::new))
        .thenApply(ignored -> {
          var states = new LinkedHashMap<SettingDefinition, SettingState>();
          reads.forEach((setting, read) -> states.put(setting, read.resultNow()));
          return states;
        });
  }

  /** {@code player}'s state of one setting. */
  CompletableFuture<SettingState> read(Player player, SettingDefinition setting) {
    return registry.get(player.getUniqueId(), setting.key());
  }

  /**
   * Changes {@code setting} to {@code value}, or resets it when {@code value} is empty, then tells
   * the player and runs {@code after} once the outcome is known (also when it failed).
   */
  void change(
      Player player, SettingDefinition setting, Optional<SettingValue> value, Runnable after) {
    if (!permitted(player, setting)) {
      player.sendMessage(
          HouseStyle.error(LABEL, Component.text(SettingsCopy.replyUnknown(setting.key()))));
      return;
    }
    var id = player.getUniqueId();
    if (!saving.add(id)) {
      player.sendMessage(HouseStyle.error(LABEL, Component.text(SettingsCopy.replyBusy())));
      return;
    }
    var write =
        value
            .map(chosen -> registry.set(id, setting.key(), chosen))
            .orElseGet(() -> registry.reset(id, setting.key()));
    var _ =
        write.whenComplete((result, failure) -> {
          saving.remove(id);
          if (!player.isOnline()) {
            return;
          }
          if (failure != null) {
            logger.error("Changing {} for {} failed", setting.key(), id, failure);
            player.sendMessage(HouseStyle.error(LABEL, Component.text(SettingsCopy.replyFailed())));
          } else {
            reply(player, setting, value.isEmpty(), result);
          }
          after.run();
        });
  }

  /** Resets every setting in {@code settings}, then runs {@code after}. */
  void resetAll(Player player, List<SettingDefinition> settings, Consumer<Boolean> after) {
    var id = player.getUniqueId();
    if (!saving.add(id)) {
      player.sendMessage(HouseStyle.error(LABEL, Component.text(SettingsCopy.replyBusy())));
      return;
    }
    // Several keys may share a store and its per-player write lock, such as identity settings.
    var resets = CompletableFuture.completedFuture(true);
    for (var setting : settings) {
      resets =
          resets.thenCompose(
              allSaved -> resetOne(player, setting).thenApply(saved -> allSaved && saved));
    }
    var _ =
        resets.whenComplete((allSaved, failure) -> {
          saving.remove(id);
          if (player.isOnline()) {
            after.accept(failure == null && allSaved);
          }
        });
  }

  private CompletableFuture<Boolean> resetOne(Player player, SettingDefinition setting) {
    if (!player.isOnline() || !permitted(player, setting)) {
      return CompletableFuture.completedFuture(false);
    }
    var id = player.getUniqueId();
    return registry
        .reset(id, setting.key())
        .handle((result, failure) -> {
          if (failure != null) {
            logger.error("Resetting {} for {} failed", setting.key(), id, failure);
            return false;
          }
          if (result instanceof Result.Err<SettingValue, String> && player.isOnline()) {
            reply(player, setting, true, result);
          }
          return result instanceof Result.Ok<SettingValue, String>;
        });
  }

  private static void reply(
      Player player,
      SettingDefinition setting,
      boolean reset,
      Result<SettingValue, String> result) {
    switch (result) {
      case Result.Ok<SettingValue, String>(var saved) -> {
        var shown = setting.display(saved);
        player.sendMessage(
            HouseStyle.success(
                LABEL,
                Component.text(
                    reset
                        ? SettingsCopy.replyReset(setting.label(), shown)
                        : SettingsCopy.replyChanged(setting.label(), shown))));
      }
      case Result.Err<SettingValue, String>(var reason) ->
          player.sendMessage(HouseStyle.error(LABEL, Component.text(reason)));
    }
  }
}
