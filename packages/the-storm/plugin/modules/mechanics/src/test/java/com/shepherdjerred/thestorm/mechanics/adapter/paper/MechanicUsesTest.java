package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.mechanics.app.MechanicActions;
import java.time.Instant;
import java.util.Map;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class MechanicUsesTest {

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void eachReportedRideDoorAndSwitchCountsOnceAndOtherMechanismsDoNot() {
    var server = MockBukkit.mock();
    server.addSimpleWorld("world");
    var player = server.addPlayer("alice");
    var actions = new MechanicActions();
    var counters = new GameCounters(() -> Instant.EPOCH);
    var uses = new MechanicUses(counters);
    uses.count(actions, server);
    assertThat(counters.drain().counts()).isEmpty();

    actions.emit(player.getUniqueId(), "lift");
    actions.emit(player.getUniqueId(), "door");
    actions.emit(player.getUniqueId(), "cooking_pot");
    uses.lightSwitch(player);

    var world = player.getWorld().getName();
    assertThat(counters.drain().counts())
        .containsOnly(
            Map.entry(
                new GameCounters.Cell(GameCounter.MECHANIC_USES, "lift", world, Instant.EPOCH), 1L),
            Map.entry(
                new GameCounters.Cell(GameCounter.MECHANIC_USES, "door", world, Instant.EPOCH), 1L),
            Map.entry(
                new GameCounters.Cell(
                    GameCounter.MECHANIC_USES, "light_switch", world, Instant.EPOCH),
                1L));
  }

  @Test
  void staffInVanishAndNpcsAreNotCounted() {
    var server = MockBukkit.mock();
    server.addSimpleWorld("world");
    var staff = server.addPlayer("staff");
    PlayerVisibility.set(staff, true);
    var npc = mock(Player.class);
    when(npc.hasMetadata("NPC")).thenReturn(true);
    var counters = new GameCounters(() -> Instant.EPOCH);
    var uses = new MechanicUses(counters);

    uses.lightSwitch(staff);
    uses.lightSwitch(npc);

    assertThat(counters.drain().counts()).isEmpty();
    PlayerVisibility.set(staff, false);
  }
}
