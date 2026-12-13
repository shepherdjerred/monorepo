package com.shepherdjerred.thestorm.core.settings;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingType;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.settings.domain.SettingsCatalog;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * Every player setting and the binding that owns it. Modules bind their keys while they enable; the
 * plugin then {@linkplain #complete completes} the registry, which fails startup unless every
 * enabled module's settings are bound and nothing else is. Reads and writes go through the binding
 * and complete on the main thread. Bind and complete on the main thread.
 */
public final class SettingsRegistry {

  private final SettingsCatalog catalog;
  private final Executor mainThread;
  private final Map<String, SettingBinding> bindings = new LinkedHashMap<>();
  private final Set<String> offlineBindings = new HashSet<>();
  private final List<Consumer<UUID>> observers = new ArrayList<>();
  private @Nullable SettingsCatalog active;

  public SettingsRegistry(SettingsCatalog catalog, Executor mainThread) {
    this.catalog = catalog;
    this.mainThread = mainThread;
  }

  /** A registry over the catalog bundled with the plugin. */
  public static SettingsRegistry bundled(Executor mainThread) {
    return new SettingsRegistry(SettingsCatalogJson.bundled(), mainThread);
  }

  /** The setting with {@code key}; a key the catalog lacks is a wiring bug. */
  public SettingDefinition definition(String key) {
    return catalog
        .find(key)
        .orElseThrow(() -> new IllegalArgumentException(key + " is not in the settings catalog"));
  }

  /**
   * Fails unless the catalog default of {@code key} is {@code runtimeDefault}, for modules whose
   * config also names a default, so a reset and a new player agree.
   */
  public void requireDefault(String key, SettingValue runtimeDefault) {
    var declared = definition(key).defaultValue();
    if (!declared.equals(runtimeDefault)) {
      throw new IllegalStateException(
          key
              + " defaults to "
              + declared.text()
              + " in the settings catalog but "
              + runtimeDefault.text()
              + " in its module's config");
    }
  }

  /** Registers the binding that owns {@code key}. */
  public void bind(String key, SettingBinding binding) {
    if (active != null) {
      throw new IllegalStateException("The settings registry is already complete");
    }
    definition(key);
    if (bindings.putIfAbsent(key, binding) != null) {
      throw new IllegalStateException(key + " is bound twice");
    }
  }

  /** Registers a binding whose read and write can run without a live player session. */
  public void bindOffline(String key, SettingBinding binding) {
    bind(key, binding);
    offlineBindings.add(key);
  }

  public boolean supportsOffline(String key) {
    return offlineBindings.contains(key);
  }

  /** Observes successful persisted changes on the main thread. */
  public Cancellable onCommitted(Consumer<UUID> observer) {
    observers.add(observer);
    return () -> observers.remove(observer);
  }

  /** Checks the bindings against the enabled modules and opens the registry for use. */
  public void complete(Set<String> enabledModules) {
    if (active != null) {
      throw new IllegalStateException("The settings registry is already complete");
    }
    var problems = catalog.coverageProblems(enabledModules, bindings.keySet());
    if (!problems.isEmpty()) {
      throw new IllegalStateException("Player settings bindings mismatch: " + problems);
    }
    active = catalog.forModules(enabledModules);
  }

  /** The settings, categories and shortcuts of the enabled modules. */
  public SettingsCatalog active() {
    var current = active;
    if (current == null) {
      throw new IllegalStateException("The settings registry is not complete");
    }
    return current;
  }

  /** {@code player}'s value of {@code key}. */
  public CompletableFuture<SettingState> get(UUID player, String key) {
    var binding = binding(key);
    return onMain(() -> binding.read(player));
  }

  /** The values to suggest in commands, filtered to the enum choices this player may use. */
  public List<String> suggestions(UUID player, String key) {
    var setting = definition(key);
    var binding = binding(key);
    return setting.type() == SettingType.ENUM
        ? setting.suggestions().stream()
            .filter(choice -> binding.offersChoice(player, choice))
            .toList()
        : setting.suggestions();
  }

  /** The value a click should move to, skipping any inapplicable enum choices. */
  public Optional<SettingValue> next(UUID player, String key, SettingValue current) {
    var binding = binding(key);
    return definition(key).next(current, choice -> binding.offersChoice(player, choice));
  }

  /** Changes {@code player}'s value of {@code key}; {@code value} must suit the definition. */
  public CompletableFuture<Result<SettingValue, String>> set(
      UUID player, String key, SettingValue value) {
    var definition = active().find(key).orElseThrow(() -> notActive(key));
    definition
        .problem(value)
        .ifPresent(problem -> {
          throw new IllegalArgumentException(problem);
        });
    var binding = binding(key);
    return onMain(() -> binding.write(player, value))
        .thenApply(result -> {
          if (result instanceof Result.Ok<SettingValue, String>(var saved)) {
            definition
                .problem(saved)
                .ifPresent(problem -> {
                  throw new IllegalStateException("binding returned an invalid value: " + problem);
                });
            if (definition.web()) {
              List.copyOf(observers).forEach(observer -> observer.accept(player));
            }
          }
          return result;
        });
  }

  /** Returns {@code player}'s value of {@code key} to the catalog default. */
  public CompletableFuture<Result<SettingValue, String>> reset(UUID player, String key) {
    return set(player, key, definition(key).defaultValue());
  }

  private SettingBinding binding(String key) {
    if (active().find(key).isEmpty()) {
      throw notActive(key);
    }
    return requireNonNull(bindings.get(key));
  }

  private static IllegalArgumentException notActive(String key) {
    return new IllegalArgumentException(key + " is not an enabled setting");
  }

  private <T> CompletableFuture<T> onMain(Supplier<CompletableFuture<T>> call) {
    CompletableFuture<T> started;
    try {
      started = call.get();
    } catch (RuntimeException failure) {
      started = CompletableFuture.failedFuture(failure);
    }
    var result = new CompletableFuture<T>();
    var _ =
        started.whenCompleteAsync(
            (value, failure) -> {
              if (failure != null) {
                result.completeExceptionally(failure);
              } else {
                result.complete(value);
              }
            },
            mainThread);
    return result;
  }
}
