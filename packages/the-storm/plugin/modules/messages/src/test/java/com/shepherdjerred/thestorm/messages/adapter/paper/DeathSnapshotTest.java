package com.shepherdjerred.thestorm.messages.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.NpcNames;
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

    var snapshot = DeathSnapshot.capture(victim, source, Optional.empty(), new NpcNames());
    assertThat(snapshot.facts().weapon()).isEqualTo(Weapon.NAMED);
    assertThat(snapshot.names()).containsEntry(Placeholder.WEAPON, Component.text("Longbow"));
  }

  @Test
  void anUnknownLauncherDoesNotBorrowTheShootersCurrentWeapon() {
    var shooter = server.addPlayer("Robin");
    var source = DamageSource.builder(DamageType.FIREWORKS).withCausingEntity(shooter).build();
    shooter.getInventory().setItemInMainHand(ItemStack.of(Material.NETHERITE_SWORD));
    var snapshot = DeathSnapshot.capture(victim, source, Optional.empty(), new NpcNames());
    assertThat(snapshot.facts().weapon()).isEqualTo(Weapon.UNKNOWN);
    assertThat(snapshot.names()).doesNotContainKey(Placeholder.WEAPON);
  }

  @Test
  void aSelfHitKeepsItsOwnSourceAndCannotInheritAnEarlierAttacker() {
    var source = DamageSource.builder(DamageType.ARROW).withCausingEntity(victim).build();
    var prior = Optional.of(attack());
    var snapshot = DeathSnapshot.capture(victim, source, prior, new NpcNames());
    assertThat(snapshot.facts().self()).isTrue();
    assertThat(snapshot.facts().killer()).isInstanceOf(Killer.None.class);
    assertThat(snapshot.names()).doesNotContainKey(Placeholder.KILLER);
  }

  @Test
  void onlyAnEnvironmentalHazardCanDescribeAnEarlierHit() {
    var prior = Optional.of(attack());
    var fall =
        DeathSnapshot.capture(
            victim, DamageSource.builder(DamageType.FALL).build(), prior, new NpcNames());
    assertThat(fall.facts().sequence()).contains(Sequence.SHOT);
    assertThat(fall.names()).containsEntry(Placeholder.KILLER, Component.text("Skeleton"));

    var shooter = server.addPlayer("Robin");
    var arrow = DamageSource.builder(DamageType.ARROW).withCausingEntity(shooter).build();
    var impact = DeathSnapshot.capture(victim, arrow, prior, new NpcNames());
    assertThat(impact.facts().sequence()).isEmpty();
    assertThat(impact.names()).containsEntry(Placeholder.KILLER, shooter.name());
  }

  @Test
  void anNpcKillerUsesItsCharacterNameAndIsNotAPlayer() {
    var guard =
        new PlayerMock(server, "npc-17", UUID.fromString("87a3d748-fb13-2207-99e3-36a79ff86c16"));
    var names = new NpcNames();
    names.register(entity ->
        entity.equals(guard) ? Optional.of(Component.text("Captain Rowan")) : Optional.empty());
    var source = DamageSource.builder(DamageType.PLAYER_ATTACK).withCausingEntity(guard).build();

    var snapshot = DeathSnapshot.capture(victim, source, Optional.empty(), names);

    assertThat(snapshot.facts().killer()).isInstanceOf(Killer.Npc.class);
    assertThat(snapshot.names())
        .containsEntry(Placeholder.KILLER, Component.text("Captain Rowan"))
        .doesNotContainKey(Placeholder.WEAPON);
  }

  private static RecentAttacks.Attack attack() {
    return new RecentAttacks.Attack(
        UUID.randomUUID(), Component.text("Skeleton"), Sequence.SHOT, Instant.EPOCH, 2);
  }
}
