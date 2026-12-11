package com.shepherdjerred.thestorm.messages.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.messages.domain.DeathFacts.Sequence;
import com.shepherdjerred.thestorm.messages.domain.DeathFacts.Weapon;
import com.shepherdjerred.thestorm.messages.domain.Killer;
import com.shepherdjerred.thestorm.messages.domain.Placeholder;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.ArrowMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class DeathSnapshotTest {
  private ServerMock server;
  private PlayerMock victim;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    victim = server.addPlayer("Alex");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void anArrowCarriesTheNamedBowAcrossAHandSwap() {
    var shooter = server.addPlayer("Robin");
    var bow = ItemStack.of(Material.BOW);
    bow.editMeta(meta -> meta.customName(Component.text("Longbow")));
    var arrow =
        new ArrowMock(server, UUID.randomUUID()) {
          @Override
          public ItemStack getWeapon() {
            return bow;
          }
        };
    shooter.getInventory().setItemInMainHand(ItemStack.of(Material.DIRT));
    var source =
        DamageSource.builder(DamageType.ARROW)
            .withDirectEntity(arrow)
            .withCausingEntity(shooter)
            .build();

    var snapshot = DeathSnapshot.capture(victim, source, Optional.empty());
    assertThat(snapshot.facts().weapon()).isEqualTo(Weapon.NAMED);
    assertThat(snapshot.names()).containsEntry(Placeholder.WEAPON, Component.text("Longbow"));
  }

  @Test
  void anUnknownLauncherDoesNotBorrowTheShootersCurrentWeapon() {
    var shooter = server.addPlayer("Robin");
    var source = DamageSource.builder(DamageType.FIREWORKS).withCausingEntity(shooter).build();
    shooter.getInventory().setItemInMainHand(ItemStack.of(Material.NETHERITE_SWORD));
    var snapshot = DeathSnapshot.capture(victim, source, Optional.empty());
    assertThat(snapshot.facts().weapon()).isEqualTo(Weapon.UNKNOWN);
    assertThat(snapshot.names()).doesNotContainKey(Placeholder.WEAPON);
  }

  @Test
  void aSelfHitKeepsItsOwnSourceAndCannotInheritAnEarlierAttacker() {
    var source = DamageSource.builder(DamageType.ARROW).withCausingEntity(victim).build();
    var prior = Optional.of(attack());
    var snapshot = DeathSnapshot.capture(victim, source, prior);
    assertThat(snapshot.facts().self()).isTrue();
    assertThat(snapshot.facts().killer()).isInstanceOf(Killer.None.class);
    assertThat(snapshot.names()).doesNotContainKey(Placeholder.KILLER);
  }

  @Test
  void onlyAnEnvironmentalHazardCanDescribeAnEarlierHit() {
    var prior = Optional.of(attack());
    var fall = DeathSnapshot.capture(victim, DamageSource.builder(DamageType.FALL).build(), prior);
    assertThat(fall.facts().sequence()).contains(Sequence.SHOT);
    assertThat(fall.names()).containsEntry(Placeholder.KILLER, Component.text("Skeleton"));

    var shooter = server.addPlayer("Robin");
    var arrow = DamageSource.builder(DamageType.ARROW).withCausingEntity(shooter).build();
    var impact = DeathSnapshot.capture(victim, arrow, prior);
    assertThat(impact.facts().sequence()).isEmpty();
    assertThat(impact.names()).containsEntry(Placeholder.KILLER, shooter.name());
  }

  private static RecentAttacks.Attack attack() {
    return new RecentAttacks.Attack(
        UUID.randomUUID(), Component.text("Skeleton"), Sequence.SHOT, Instant.EPOCH, 2);
  }
}
