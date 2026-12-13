package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountWire;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** Invokes and checks all player bindings on the main thread. */
final class AccountPlayerSettings {

  private enum Access {
    ALLOWED,
    DEFER,
    DENY
  }

  private final Server server;
  private final Scheduler scheduler;
  private final SettingsRegistry registry;

  AccountPlayerSettings(Server server, Scheduler scheduler, SettingsRegistry registry) {
    this.server = server;
    this.scheduler = scheduler;
    this.registry = registry;
  }

  CompletableFuture<Optional<AccountWire.Ack>> apply(AccountWire.Change change) {
    return CompletableFuture.completedFuture(change)
        .thenComposeAsync(this::changeOnMain, scheduler.mainThread());
  }

  private CompletableFuture<Optional<AccountWire.Ack>> changeOnMain(AccountWire.Change change) {
    var definition = registry.active().find(change.key()).filter(SettingDefinition::web);
    if (definition.isEmpty()) return reject(SettingsCopy.webDisabledSetting());
    var setting = definition.orElseThrow();
    if (setting.problem(change.value()).isPresent()) return reject(SettingsCopy.webInvalidValue());
    return switch (access(change.player(), setting)) {
      case DEFER -> deferred();
      case DENY -> reject(SettingsCopy.webPermission());
      case ALLOWED ->
          registry
              .get(change.player(), change.key())
              .thenComposeAsync(state -> afterRead(change, setting, state), scheduler.mainThread());
    };
  }

  private CompletableFuture<Optional<AccountWire.Ack>> afterRead(
      AccountWire.Change change, SettingDefinition setting, SettingState state) {
    var access = access(change.player(), setting);
    if (access == Access.DENY) return reject(SettingsCopy.webPermission());
    if (access == Access.DEFER) return deferred();
    if (state instanceof SettingState.Unavailable _) return deferred();
    if (state instanceof SettingState.Available(var value) && value.equals(change.value())) {
      return CompletableFuture.completedFuture(Optional.of(new AccountWire.Applied(value)));
    }
    return registry
        .set(change.player(), setting.key(), change.value())
        .thenApply(result ->
            Optional.of(
                switch (result) {
                  case Result.Ok<SettingValue, String>(var value) -> new AccountWire.Applied(value);
                  case Result.Err<SettingValue, String>(var reason) ->
                      new AccountWire.Rejected(reason);
                }));
  }

  private Access access(UUID id, SettingDefinition setting) {
    var player = server.getPlayer(id);
    if (player == null) {
      return setting.permission().isPresent() || !registry.supportsOffline(setting.key())
          ? Access.DEFER
          : Access.ALLOWED;
    }
    return permitted(player, setting) ? Access.ALLOWED : Access.DENY;
  }

  private static CompletableFuture<Optional<AccountWire.Ack>> reject(String reason) {
    return CompletableFuture.completedFuture(Optional.of(new AccountWire.Rejected(reason)));
  }

  private static CompletableFuture<Optional<AccountWire.Ack>> deferred() {
    return CompletableFuture.completedFuture(Optional.empty());
  }

  private static boolean permitted(Player player, SettingDefinition setting) {
    return setting.permission().map(player::hasPermission).orElse(true);
  }

  record Subject(UUID id, String name, List<String> keys) {}

  Subject subject(Player player) {
    var keys =
        registry.active().settings().stream()
            .filter(SettingDefinition::web)
            .filter(setting -> permitted(player, setting))
            .map(SettingDefinition::key)
            .toList();
    return new Subject(player.getUniqueId(), player.getName(), keys);
  }

  CompletableFuture<AccountWire.Snapshot> snapshot(Subject subject) {
    var reads = new LinkedHashMap<String, CompletableFuture<SettingState>>();
    subject
        .keys()
        .forEach(key ->
            reads.put(
                key,
                registry
                    .get(subject.id(), key)
                    .exceptionally(
                        _ -> new SettingState.Unavailable(SettingsCopy.webReadUnavailable()))));
    return CompletableFuture.allOf(reads.values().toArray(CompletableFuture<?>[]::new))
        .thenApply(_ -> {
          var values = new LinkedHashMap<String, SettingState>();
          reads.forEach((key, read) -> values.put(key, read.resultNow()));
          return new AccountWire.Snapshot(subject.name(), values);
        });
  }
}
