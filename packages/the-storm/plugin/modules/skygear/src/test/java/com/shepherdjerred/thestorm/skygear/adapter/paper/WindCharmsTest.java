package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import java.time.Duration;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** The Wind Charm saves once, then needs its ten minutes. */
final class WindCharmsTest {

  private final Harness harness = new Harness();
  private final PlayerMock player = harness.player("Faller");
  private final Travellers travellers = new Travellers(harness.runtime, harness.store);
  private final WindCharms charms = new WindCharms(harness.runtime, harness.items, travellers);

  @BeforeEach
  void setUp() {
    travellers.load(List.of());
    harness.server.getPluginManager().registerEvents(charms, harness.plugin);
    harness.skylands.getBlockAt(20, 80, 20).setType(Material.STONE);
    harness.skylands.getBlockAt(30, 80, 20).setType(Material.STONE);
    step(20);
    step(30);
    player.teleport(new Location(harness.skylands, 60, -130, 20));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private void step(int x) {
    var from = new Location(harness.skylands, x - 1.5, 81, 20.5);
    var to = new Location(harness.skylands, x + 0.5, 81, 20.5);
    player.teleport(to);
    player.setOnGround(true);
    charms.onMove(new PlayerMoveEvent(player, from, to));
  }

  private void carry(GearKind kind) {
    player.getInventory().setItem(27, harness.items.create(kind, 1));
  }

  private EntityDamageEvent hurt(DamageCause cause, double damage) {
    var type = cause == DamageCause.VOID ? DamageType.OUT_OF_WORLD : DamageType.FALL;
    return player.simulateDamage(damage, DamageSource.builder(type).build());
  }

  private void settle() {
    for (var round = 0; round < 10; round++) {
      harness.server.getScheduler().performOneTick();
      harness.main.settle();
    }
  }

  private int carried(GearKind kind) {
    return harness.count(player.getInventory(), kind);
  }

  @Test
  void theVoidThrowsYouBackToTheLastSafeGround() {
    carry(GearKind.WIND_CHARM);

    assertThat(hurt(DamageCause.VOID, 4).isCancelled()).isTrue();
    settle();

    assertThat(player.getLocation().getBlockX()).isEqualTo(30);
    assertThat(player.getLocation().getBlockY()).isEqualTo(81);
    assertThat(carried(GearKind.WIND_CHARM)).isZero();
    assertThat(carried(GearKind.SPENT_WIND_CHARM)).isEqualTo(1);
  }

  @Test
  void groundThatIsGoneIsSkippedForTheOneBefore() {
    carry(GearKind.WIND_CHARM);
    harness.skylands.getBlockAt(30, 80, 20).setType(Material.AIR);

    hurt(DamageCause.VOID, 4);
    settle();

    assertThat(player.getLocation().getBlockX()).isEqualTo(20);
  }

  @Test
  void onlyADeadlyFallSpendsIt() {
    carry(GearKind.WIND_CHARM);

    assertThat(hurt(DamageCause.FALL, 5).isCancelled()).isFalse();
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
    assertThat(hurt(DamageCause.FALL, 200).isCancelled()).isTrue();
  }

  @Test
  void withoutACharmTheVoidKills() {
    carry(GearKind.SPENT_WIND_CHARM);

    assertThat(hurt(DamageCause.VOID, 4).isCancelled()).isFalse();
  }

  @Test
  void aSecondCharmDoesNotHelpUntilTenMinutesHavePassed() {
    carry(GearKind.WIND_CHARM);
    hurt(DamageCause.VOID, 4);
    settle();
    carry(GearKind.WIND_CHARM);

    harness.clock.advance(Duration.ofMinutes(10).minusSeconds(1));
    assertThat(hurt(DamageCause.VOID, 4).isCancelled()).isFalse();
    harness.clock.advance(Duration.ofSeconds(1));
    assertThat(hurt(DamageCause.VOID, 4).isCancelled()).isTrue();
  }

  @Test
  void leavingWhileBeingSavedKeepsTheCharm() {
    carry(GearKind.WIND_CHARM);
    hurt(DamageCause.VOID, 4);
    charms.onQuit(
        new PlayerQuitEvent(
            player,
            net.kyori.adventure.text.Component.empty(),
            PlayerQuitEvent.QuitReason.DISCONNECTED));

    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
    assertThat(travellers.recharge(player.getUniqueId())).isZero();
  }

  @Test
  void itDoesNothingInAnArena() {
    carry(GearKind.WIND_CHARM);
    harness.inArena.add(player.getUniqueId());

    assertThat(hurt(DamageCause.VOID, 4).isCancelled()).isFalse();
    assertThat(carried(GearKind.WIND_CHARM)).isEqualTo(1);
  }
}
