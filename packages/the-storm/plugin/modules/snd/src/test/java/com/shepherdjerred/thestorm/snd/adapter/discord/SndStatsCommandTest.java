package com.shepherdjerred.thestorm.snd.adapter.discord;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.discord.app.DiscordCommand;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.Test;

final class SndStatsCommandTest {

  @Test
  void commandUsesTheSearchAndDestroyName() {
    var handler =
        new SndStatsCommand(
            unused(MatchStore.class),
            unused(PlayerDirectory.class),
            ComponentLogger.logger("snd-stats-test"));
    var canonical = handler.command();
    assertThat(canonical.name()).isEqualTo("snd-stats");
    var replies = new ArrayList<String>();
    var request = new DiscordCommand.Request(Map.of(), 1L, Optional.empty());
    canonical.handler().answer(request, replies::add);
    assertThat(replies).containsExactly("Name a player.");
  }

  private static <T> T unused(Class<T> type) {
    return type.cast(
        Proxy.newProxyInstance(
            type.getClassLoader(),
            new Class<?>[] {type},
            (proxy, method, args) -> {
              throw new AssertionError("Unexpected " + method.getName());
            }));
  }

  @Test
  void summarisesACareer() {
    assertThat(SndStatsCommand.text("Alice_", new MatchStore.Career(5, 3, 1, 12, 8)))
        .isEqualTo("**Alice\\_**: 5 matches, 3 wins, 1 losses · 12 kills, 8 deaths (K/D 1.50)");
    assertThat(SndStatsCommand.text("Bob", new MatchStore.Career(1, 1, 0, 4, 0)))
        .endsWith("(K/D 4)");
    assertThat(SndStatsCommand.text("Carol", new MatchStore.Career(0, 0, 0, 0, 0)))
        .isEqualTo("**Carol** has not played Search and Destroy yet.");
  }
}
