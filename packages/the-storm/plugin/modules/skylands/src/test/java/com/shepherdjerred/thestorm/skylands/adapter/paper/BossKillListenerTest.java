package com.shepherdjerred.thestorm.skylands.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Statistic;
import org.bukkit.World;
import org.bukkit.boss.DragonBattle;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.EnderCrystal;
import org.bukkit.entity.EnderDragon;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wither;
import org.bukkit.entity.Wolf;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.persistence.PersistentDataContainerMock;

final class BossKillListenerTest {
  private record Credit(UUID player, EntryBoss boss) {}

  private final List<Credit> credits = new ArrayList<>();
  private final BossKillListener listener =
      new BossKillListener((player, boss) -> credits.add(new Credit(player, boss)));
  private World world;
  private PlayerMock alice;
  private PlayerMock bob;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    alice = server.addPlayer("alice");
    bob = server.addPlayer("bob");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private static <T extends LivingEntity> T boss(Class<T> type) {
    var boss = mock(type);
    var data = new PersistentDataContainerMock();
    when(boss.getPersistentDataContainer()).thenReturn(data);
    return boss;
  }

  private static DamageSource by(@Nullable Entity cause, DamageType type) {
    var source = mock(DamageSource.class);
    when(source.getCausingEntity()).thenReturn(cause);
    when(source.getDamageType()).thenReturn(type);
    return source;
  }

  private void hit(Entity victim, DamageSource source) {
    var event = mock(EntityDamageEvent.class);
    when(event.getEntity()).thenReturn(victim);
    when(event.getDamageSource()).thenReturn(source);
    listener.damage(event);
  }

  private void hit(Entity victim, Entity attacker) {
    hit(victim, by(attacker, DamageType.PLAYER_ATTACK));
  }

  private void die(LivingEntity victim) {
    var event = mock(EntityDeathEvent.class);
    when(event.getEntity()).thenReturn(victim);
    listener.death(event);
  }

  private static Credit wither(Player player) {
    return new Credit(player.getUniqueId(), EntryBoss.WITHER);
  }

  private static Credit dragon(Player player) {
    return new Credit(player.getUniqueId(), EntryBoss.ENDER_DRAGON);
  }

  @Test
  void everyoneWhoHurtTheBossIsCreditedWhenItDies() {
    var wither = boss(Wither.class);
    hit(wither, alice);
    hit(wither, bob);
    hit(wither, alice);
    assertThat(credits).isEmpty();
    die(wither);
    assertThat(credits).containsExactly(wither(alice), wither(bob));
  }

  @Test
  void theKillerCountsEvenWithoutAnEarlierBlow() {
    var dragon = boss(EnderDragon.class);
    when(dragon.getKiller()).thenReturn(alice);
    die(dragon);
    assertThat(credits).containsExactly(dragon(alice));
  }

  @Test
  void aPetFightsForItsOwner() {
    var wolf = mock(Wolf.class);
    when(wolf.getOwner()).thenReturn(alice);
    var wither = boss(Wither.class);
    hit(wither, wolf);
    hit(wither, mock(Zombie.class));
    die(wither);
    assertThat(credits).containsExactly(wither(alice));
  }

  @Test
  void breakingACrystalHelpsAgainstTheDragonOfThatWorld() {
    var dragon = boss(EnderDragon.class);
    var battle = mock(DragonBattle.class);
    when(battle.getEnderDragon()).thenReturn(dragon);
    var end = mock(World.class);
    when(end.getEnderDragonBattle()).thenReturn(battle);
    var crystal = mock(EnderCrystal.class);
    when(crystal.getWorld()).thenReturn(end);
    hit(crystal, alice);
    die(dragon);
    assertThat(credits).containsExactly(dragon(alice));

    var elsewhere = mock(EnderCrystal.class);
    when(elsewhere.getWorld()).thenReturn(mock(World.class));
    hit(elsewhere, bob);
    assertThat(credits).hasSize(1);
  }

  @Test
  void aBedCountsForWhoeverIsWithinReachOfIt() {
    alice.teleport(new Location(world, 0, 64, 0));
    bob.teleport(new Location(world, 40, 64, 0));
    var bed = by(null, DamageType.BAD_RESPAWN_POINT);
    when(bed.getDamageLocation()).thenReturn(new Location(world, 3, 64, 0));
    var dragon = boss(EnderDragon.class);
    hit(dragon, bed);
    die(dragon);
    assertThat(credits).containsExactly(dragon(alice));
  }

  @Test
  void otherMobsAndOtherDamageCreditNobody() {
    var zombie = boss(Zombie.class);
    hit(zombie, alice);
    die(zombie);
    var wither = boss(Wither.class);
    hit(wither, by(null, DamageType.FALL));
    die(wither);
    assertThat(credits).isEmpty();
  }

  @Test
  void killsTheGameCountedBeforeNowAreCreditedOnJoining() {
    listener.join(new PlayerJoinEvent(alice, Component.empty()));
    assertThat(credits).isEmpty();
    alice.setStatistic(Statistic.KILL_ENTITY, EntityType.WITHER, 2);
    bob.setStatistic(Statistic.KILL_ENTITY, EntityType.ENDER_DRAGON, 1);
    listener.join(new PlayerJoinEvent(alice, Component.empty()));
    listener.join(new PlayerJoinEvent(bob, Component.empty()));
    assertThat(credits).containsExactly(wither(alice), dragon(bob));
  }
}
