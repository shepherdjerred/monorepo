package com.shepherdjerred.thestorm.quests.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import com.shepherdjerred.thestorm.npcs.app.NpcRef;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class GiverVisitsTest {

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aGiverConversationCountsOnceAndACancelledOrOtherClickDoesNot() {
    var server = MockBukkit.mock();
    server.addSimpleWorld("world");
    var player = server.addPlayer("alice");
    var counters = new GameCounters(() -> Instant.EPOCH);
    server
        .getPluginManager()
        .registerEvents(
            new GiverVisits(counters, QuestContent.empty(), "board"),
            MockBukkit.createMockPlugin());

    var taken = click(player, "board");
    taken.setCancelled(true);
    server.getPluginManager().callEvent(taken);
    server.getPluginManager().callEvent(click(player, "baker"));
    PlayerVisibility.set(player, true);
    server.getPluginManager().callEvent(click(player, "board"));
    PlayerVisibility.set(player, false);
    assertThat(counters.drain().counts()).isEmpty();

    server.getPluginManager().callEvent(click(player, "board"));
    assertThat(counters.drain().counts())
        .containsExactly(
            Map.entry(
                new GameCounters.Cell(
                    GameCounter.QUEST_GIVER_VISITS,
                    "board",
                    player.getWorld().getName(),
                    Instant.EPOCH),
                1L));
  }

  private static NpcInteractEvent click(org.bukkit.entity.Player player, String npc) {
    return new NpcInteractEvent(player, new NpcRef(npc, npc, Set.of(), Optional.empty()));
  }
}
