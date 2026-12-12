package com.shepherdjerred.thestorm.core.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.Test;

final class SettingsRegistryTest {

  private static final UUID PLAYER = new UUID(0, 1);

  /** Runs tasks only when drained, like the main thread's next tick. */
  private static final class Ticks implements Executor {
    final List<Runnable> queued = new ArrayList<>();

    @Override
    public void execute(Runnable task) {
      queued.add(task);
    }

    void drain() {
      while (!queued.isEmpty()) {
        queued.removeFirst().run();
      }
    }
  }

  private final Ticks ticks = new Ticks();
  private final SettingsRegistry registry =
      new SettingsRegistry(SettingsCatalogJson.parse(catalog()), ticks);
  private final Map<UUID, Boolean> stored = new HashMap<>();

  private static String catalog() {
    return """
    {"version": 1,
     "categories": [{"id": "chat", "label": "Chat", "description": "Chat.", "icon": "minecraft:book"}],
     "shortcuts": [{"module": "titles", "command": "title", "label": "Titles",
                    "description": "Titles.", "icon": "minecraft:name_tag"}],
     "settings": [
       {"key": "chat.messages", "module": "chat", "category": "chat", "type": "bool",
        "default": true, "label": "Messages", "description": "Get messages.", "web": true},
       {"key": "towns.pvp", "module": "towns", "category": "chat", "type": "bool",
        "default": true, "label": "PvP", "description": "Fight.", "web": true}
     ]}
    """;
  }

  private SettingBinding messages() {
    return SettingBinding.of(
        player -> SettingBinding.available(SettingValue.of(stored.getOrDefault(player, true))),
        (player, value) -> {
          if (SettingBinding.on(value) && player.equals(new UUID(0, 9))) {
            return SettingBinding.refused("Not for you.");
          }
          stored.put(player, SettingBinding.on(value));
          return SettingBinding.saved(value);
        });
  }

  @Test
  void bindingAKeyOutsideTheCatalogOrTwiceFails() {
    assertThatThrownBy(() -> registry.bind("chat.unknown", messages()))
        .hasMessageContaining("not in the settings catalog");
    registry.bind("chat.messages", messages());
    assertThatThrownBy(() -> registry.bind("chat.messages", messages()))
        .hasMessageContaining("bound twice");
  }

  @Test
  void completeFailsWhenAnEnabledModuleLeavesAKeyUnbound() {
    registry.bind("chat.messages", messages());
    assertThatThrownBy(() -> registry.complete(Set.of("chat", "towns")))
        .hasMessageContaining("towns.pvp has no binding from module towns");
  }

  @Test
  void completeFailsWhenADisabledModuleBound() {
    registry.bind("chat.messages", messages());
    registry.bind("towns.pvp", messages());
    assertThatThrownBy(() -> registry.complete(Set.of("chat")))
        .hasMessageContaining("towns.pvp is bound but its module towns is not enabled");
  }

  @Test
  void readsWritesAndResetsThroughTheBindingOnTheMainThread() {
    registry.bind("chat.messages", messages());
    assertThatThrownBy(() -> registry.get(PLAYER, "chat.messages"))
        .hasMessageContaining("not complete");
    registry.complete(Set.of("chat", "titles"));
    assertThat(registry.active().settings()).hasSize(1);
    assertThat(registry.active().shortcuts()).hasSize(1);

    var written = registry.set(PLAYER, "chat.messages", SettingValue.of(false));
    assertThat(written).isNotDone();
    ticks.drain();
    assertThat(written).isCompletedWithValue(Result.ok(SettingValue.of(false)));

    var read = registry.get(PLAYER, "chat.messages");
    ticks.drain();
    assertThat(read).isCompletedWithValue(new SettingState.Available(SettingValue.of(false)));

    var reset = registry.reset(PLAYER, "chat.messages");
    ticks.drain();
    assertThat(reset).isCompletedWithValue(Result.ok(SettingValue.of(true)));
    assertThat(stored).containsEntry(PLAYER, true);

    var refused = registry.set(new UUID(0, 9), "chat.messages", SettingValue.of(true));
    ticks.drain();
    assertThat(refused).isCompletedWithValue(Result.err("Not for you."));
  }

  @Test
  void rejectsMistypedValuesAndDisabledKeys() {
    registry.bind("chat.messages", messages());
    registry.complete(Set.of("chat"));
    assertThatThrownBy(() -> registry.set(PLAYER, "chat.messages", SettingValue.number(1)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> registry.get(PLAYER, "towns.pvp"))
        .hasMessageContaining("not an enabled setting");
  }

  @Test
  void aBindingThatThrowsFailsTheFutureAndAnInvalidResultIsABug() {
    registry.bind(
        "chat.messages",
        SettingBinding.of(
            player -> {
              throw new IllegalStateException("store is gone");
            },
            (player, value) -> SettingBinding.saved(SettingValue.choice("loud"))));
    registry.complete(Set.of("chat"));
    var read = registry.get(PLAYER, "chat.messages");
    ticks.drain();
    assertThat(read).failsWithin(Duration.ZERO);
    var written = registry.set(PLAYER, "chat.messages", SettingValue.of(true));
    ticks.drain();
    assertThat(written).failsWithin(Duration.ZERO);
  }

  @Test
  void requireDefaultComparesWithTheCatalog() {
    registry.requireDefault("chat.messages", SettingValue.of(true));
    assertThatThrownBy(() -> registry.requireDefault("chat.messages", SettingValue.of(false)))
        .hasMessageContaining("defaults to true in the settings catalog but false");
  }

  @Test
  void completedFutureHelpersMatchTheirStates() {
    assertThat(SettingBinding.unavailable("Link first."))
        .isCompletedWithValue(new SettingState.Unavailable("Link first."));
    assertThat(SettingBinding.choice(SettingValue.choice("gui"))).isEqualTo("gui");
    assertThatThrownBy(() -> SettingBinding.on(SettingValue.choice("gui")))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
