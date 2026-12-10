package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.trail.Trails;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Wolf;
import org.bukkit.event.player.PlayerQuitEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Allies through the towns port and tamed pets; trails and wisps forgotten when a player goes. */
final class AlliesTest {

  private static final UUID TOWN = UUID.fromString("00000000-0000-4000-8000-0000000000aa");

  private final Harness harness = new Harness();

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private PlayerMock player(String name, double x) {
    var player = harness.server.addPlayer(name);
    player.teleport(new Location(harness.world, x, 64, 0));
    return player;
  }

  private Wolf wolf(double x, PlayerMock owner) {
    var wolf = harness.world.spawn(new Location(harness.world, x, 64, 0), Wolf.class);
    wolf.setTamed(true);
    wolf.setOwner(owner);
    return wolf;
  }

  @Test
  void theCasterTheirTownMatesAndTheirPetsAreAllies() {
    var caster = player("Caster", 0);
    var neighbour = player("Neighbour", 3);
    var stranger = player("Stranger", 2);
    var farNeighbour = player("Far", 40);
    var pet = wolf(1, caster);
    var strangersPet = wolf(4, stranger);
    var towns =
        Map.of(
            caster.getUniqueId(), TOWN,
            neighbour.getUniqueId(), TOWN,
            farNeighbour.getUniqueId(), TOWN);
    TownMembership membership = player -> Optional.ofNullable(towns.get(player));

    var allies = new Allies(Optional.of(membership)).around(caster, 8);

    assertThat(allies).containsExactly(caster, pet, neighbour);
    assertThat(allies).doesNotContain(stranger, strangersPet, farNeighbour);
  }

  @Test
  void withoutTownsOnlyTheCasterAndTheirPetsCount() {
    var caster = player("Caster", 0);
    player("Neighbour", 3);
    var pet = wolf(1, caster);

    assertThat(new Allies(Optional.empty()).around(caster, 8)).containsExactly(caster, pet);
  }

  @Test
  void aPlayerWhoLeavesTakesTheirTrailAndLightWithThem() {
    var state = new SpellState();
    var player = player("Caster", 0);
    var listener = new TrailListener(state);
    var id = player.getUniqueId();
    var now = harness.clock.instant();
    state.trails().record(id, new Trails.Sample(now, "minecraft:world", new Vec3(0, 64, 0), 0, 0));
    state.wisps().start(id, now.plusSeconds(60), 4, java.time.Duration.ofSeconds(6));

    listener.onQuit(
        new PlayerQuitEvent(player, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));

    assertThat(state.trails().size(id)).isZero();
    assertThat(state.wisps().active(now)).isEmpty();
  }
}
