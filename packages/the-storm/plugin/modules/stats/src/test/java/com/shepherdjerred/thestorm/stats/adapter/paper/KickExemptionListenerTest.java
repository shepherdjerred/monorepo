package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.stats.domain.JoinMovementGrace;
import com.shepherdjerred.thestorm.stats.domain.KickExemptionConfig;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Statistic;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.view.BeaconView;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;

final class KickExemptionListenerTest {

  private static final Instant BLAST = Instant.parse("2026-12-16T09:59:56Z");
  private static final UUID BEDROCK = new UUID(0L, 0x901f7180b8202L);
  private static final UUID JAVA = UUID.fromString("9539add5-4359-4611-9984-2d23336359a3");

  private static final KickExemptionConfig.TrustedFloating TRUSTED =
      new KickExemptionConfig.TrustedFloating(
          List.of(
              new KickExemptionConfig.Tier(2, 1),
              new KickExemptionConfig.Tier(10, 2),
              new KickExemptionConfig.Tier(20, 3)),
          3,
          5_000L,
          60,
          List.of("Simulation", "GroundSpoof", "Timer", "Phase", "NoFall"));

  /** Vanilla's PLAY_ONE_MINUTE counts ticks: 72,000 per hour. */
  private static final int TICKS_PER_HOUR = 72_000;

  private final AtomicReference<Instant> now = new AtomicReference<>(BLAST);
  private GameMetrics metrics;
  private Logger logger;
  private KickEvidenceTracker evidence;
  private KickExemptionListener listener;
  private KickExemptions exemptions;
  private JoinMovementGrace joinGrace;

  @BeforeEach
  void setUp() {
    metrics = new GameMetrics();
    logger = mock(Logger.class);
    evidence = new KickEvidenceTracker(now::get);
    exemptions = new KickExemptions(new KickExemptionConfig(6_000L, 2, 5_000L, TRUSTED));
    joinGrace = new JoinMovementGrace(() -> true);
    listener =
        new KickExemptionListener(
            new KickExemptionListener.KickHandling(exemptions, evidence, joinGrace),
            now::get,
            new KickExemptionListener.Sinks(metrics, logger));
  }

  @Test
  void aFloatingKickDuringJoinGraceResetsFlyingTicksAndPreservesTheMovementCooldown() {
    var newcomer = player(JAVA, "world");
    listener.onJoin(new PlayerJoinEvent(newcomer, Component.empty()));
    exemptions.movementFinding(JAVA, BLAST);

    now.set(BLAST.plusSeconds(4));
    var first = kick(newcomer, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(first);
    assertThat(first.isCancelled()).isTrue();
    verify(newcomer).resetFlyingTicks();
    assertThat(exemptions()).containsEntry(List.of("flying_player", "join_movement_grace"), 1L);
    assertThat(loggedText()).contains("exemption=join_movement_grace detail=joinAgeMs=4000");
    assertThat(evidence.snapshot(JAVA).summary(now.get()))
        .startsWith("exempted=join_movement_grace joinAgeMs=4000");

    var second = kick(newcomer, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(second);
    assertThat(second.isCancelled()).isFalse();
    assertThat(evidence.snapshot(JAVA).summary(now.get()))
        .contains("exemptionDenied=movement_finding");
  }

  @Test
  void aPacketRecoverySpendsTheSameGraceAsAFloatingKick() {
    var newcomer = player(BEDROCK, "world");
    listener.onJoin(new PlayerJoinEvent(newcomer, Component.empty()));
    now.set(BLAST.plusSeconds(4));
    assertThat(joinGrace.tryRecover(BEDROCK, now.get())).isPresent();

    var floating = kick(newcomer, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(floating);
    assertThat(floating.isCancelled()).isFalse();
    assertThat(exemptions()).isEmpty();
  }

  @Test
  void bedrockFloatingRightAfterAnExplosionIsCancelledCountedAndLoggedOnce() {
    var player = player(BEDROCK, "world");
    listener.onExplosionDamage(damage(player, EntityDamageEvent.DamageCause.ENTITY_EXPLOSION));

    now.set(BLAST.plusSeconds(5));
    var first = kick(player, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(first);
    now.set(BLAST.plusMillis(5_050L));
    var second = kick(player, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(second);

    assertThat(first.isCancelled()).isTrue();
    assertThat(second.isCancelled()).isTrue();
    assertThat(exemptions())
        .containsEntry(List.of("flying_player", "bedrock_explosion_floating"), 2L);
    assertThat(evidence.snapshot(BEDROCK).summary(now.get()))
        .startsWith("exempted=bedrock_explosion_floating explosion 5050ms ago");
    assertThat(loggedExemptions()).isEqualTo(1);
  }

  @Test
  void bedrockFloatingAfterTheWindowStillKicks() {
    var player = player(BEDROCK, "world");
    listener.onExplosionDamage(damage(player, EntityDamageEvent.DamageCause.BLOCK_EXPLOSION));

    now.set(BLAST.plusMillis(6_001L));
    var late = kick(player, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(late);

    assertThat(late.isCancelled()).isFalse();
    assertThat(exemptions()).isEmpty();
    assertThat(loggedExemptions()).isZero();
  }

  @Test
  void explosionKnockbackOpensTheWindowButOtherKnockbackDoesNot() {
    var pushed = player(BEDROCK, "world");
    listener.onExplosionKnockback(
        new EntityKnockbackEvent(pushed, EntityKnockbackEvent.Cause.ENTITY_ATTACK, new Vector()));
    now.set(BLAST.plusSeconds(5));
    var notExplosion = kick(pushed, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(notExplosion);
    assertThat(notExplosion.isCancelled()).isFalse();

    listener.onExplosionKnockback(
        new EntityKnockbackEvent(pushed, EntityKnockbackEvent.Cause.EXPLOSION, new Vector()));
    now.set(BLAST.plusSeconds(9));
    var blasted = kick(pushed, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(blasted);
    assertThat(blasted.isCancelled()).isTrue();
  }

  @Test
  void javaPlayersAndNonExplosionDamageNeverGetTheFloatingExemption() {
    var java = player(JAVA, "world");
    listener.onExplosionDamage(damage(java, EntityDamageEvent.DamageCause.ENTITY_EXPLOSION));
    var bedrock = player(BEDROCK, "world");
    listener.onExplosionDamage(damage(bedrock, EntityDamageEvent.DamageCause.FALL));

    now.set(BLAST.plusSeconds(5));
    var javaKick = kick(java, PlayerKickEvent.Cause.FLYING_PLAYER);
    var bedrockKick = kick(bedrock, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(javaKick);
    listener.onKick(bedrockKick);

    assertThat(javaKick.isCancelled()).isFalse();
    assertThat(bedrockKick.isCancelled()).isFalse();
  }

  @Test
  void creativeSpamIsForgivenUpToTheCeilingThenKicks() {
    var player = player(JAVA, "creative");
    var forgiven1 = kick(player, PlayerKickEvent.Cause.SPAM);
    var forgiven2 = kick(player, PlayerKickEvent.Cause.SPAM);
    var kicked = kick(player, PlayerKickEvent.Cause.SPAM);
    listener.onKick(forgiven1);
    listener.onKick(forgiven2);
    listener.onKick(kicked);

    assertThat(forgiven1.isCancelled()).isTrue();
    assertThat(forgiven2.isCancelled()).isTrue();
    assertThat(kicked.isCancelled()).isFalse();
    assertThat(exemptions()).containsExactlyEntriesOf(Map.of(List.of("spam", "creative_spam"), 2L));
    assertThat(loggedExemptions()).isEqualTo(1);
  }

  @Test
  void spamInAnyOtherWorldStillKicks() {
    for (var world : List.of("world", "map2", "frontier", "skylands", "rwf_lobby")) {
      var spam = kick(player(JAVA, world), PlayerKickEvent.Cause.SPAM);
      listener.onKick(spam);
      assertThat(spam.isCancelled()).as(world).isFalse();
    }
    assertThat(exemptions()).isEmpty();
  }

  @Test
  void theInvalidBeaconEffectKickIsCancelled() {
    var player = player(JAVA, "map2");
    var beacon = mock(BeaconView.class);
    when(beacon.getTier()).thenReturn(0);
    when(player.getOpenInventory()).thenReturn(beacon);
    var kick =
        new PlayerKickEvent(
            player,
            Component.translatable(KickExemptionListener.BEACON_KICK_KEY),
            Component.empty(),
            PlayerKickEvent.Cause.ILLEGAL_ACTION);
    listener.onKick(kick);

    assertThat(kick.isCancelled()).isTrue();
    assertThat(exemptions())
        .containsExactlyEntriesOf(Map.of(List.of("illegal_action", "invalid_beacon_effect"), 1L));
    assertThat(evidence.snapshot(JAVA).summary(now.get()))
        .startsWith("exempted=invalid_beacon_effect pyramid tier 0");
  }

  @Test
  void otherIllegalActionsKickEvenWithABeaconOpen() {
    var player = player(JAVA, "map2");
    when(player.getOpenInventory()).thenReturn(mock(BeaconView.class));
    var hotbar =
        new PlayerKickEvent(
            player,
            Component.text("Invalid hotbar selection (Hacking?)"),
            Component.empty(),
            PlayerKickEvent.Cause.ILLEGAL_ACTION);
    listener.onKick(hotbar);
    assertThat(hotbar.isCancelled()).isFalse();

    var elsewhere = player(JAVA, "map2");
    when(elsewhere.getOpenInventory()).thenReturn(mock(InventoryView.class));
    var noBeacon =
        new PlayerKickEvent(
            elsewhere,
            Component.translatable(KickExemptionListener.BEACON_KICK_KEY),
            Component.empty(),
            PlayerKickEvent.Cause.ILLEGAL_ACTION);
    listener.onKick(noBeacon);
    assertThat(noBeacon.isCancelled()).isFalse();
    assertThat(exemptions()).isEmpty();
  }

  @Test
  void unrelatedCausesAndNpcsAreLeftAlone() {
    var bedrock = player(BEDROCK, "creative");
    listener.onExplosionDamage(damage(bedrock, EntityDamageEvent.DamageCause.ENTITY_EXPLOSION));
    for (var cause :
        List.of(
            PlayerKickEvent.Cause.INVALID_PLAYER_MOVEMENT,
            PlayerKickEvent.Cause.TIMEOUT,
            PlayerKickEvent.Cause.PLUGIN,
            PlayerKickEvent.Cause.FLYING_VEHICLE)) {
      var kick = kick(bedrock, cause);
      listener.onKick(kick);
      assertThat(kick.isCancelled()).as(cause.name()).isFalse();
    }

    var npc = player(JAVA, "creative");
    when(npc.hasMetadata("NPC")).thenReturn(true);
    var npcSpam = kick(npc, PlayerKickEvent.Cause.SPAM);
    listener.onKick(npcSpam);
    assertThat(npcSpam.isCancelled()).isFalse();
    assertThat(exemptions()).isEmpty();
  }

  @Test
  void leavingClearsTheExplosionWindow() {
    var player = player(BEDROCK, "world");
    listener.onExplosionDamage(damage(player, EntityDamageEvent.DamageCause.ENTITY_EXPLOSION));
    listener.onQuit(
        new PlayerQuitEvent(player, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));

    now.set(BLAST.plusSeconds(5));
    var kick = kick(player, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(kick);
    assertThat(kick.isCancelled()).isFalse();
  }

  @Test
  void aRegularsFloatingKickSpendsATokenAndIsCountedWithItsExemption() {
    var regular = player(JAVA, "world");
    when(regular.getStatistic(Statistic.PLAY_ONE_MINUTE)).thenReturn(2 * TICKS_PER_HOUR);

    var lagSpike = kick(regular, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(lagSpike);
    now.set(BLAST.plusMillis(50L));
    var nextTick = kick(regular, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(nextTick);

    assertThat(lagSpike.isCancelled()).isTrue();
    assertThat(nextTick.isCancelled()).isTrue();
    assertThat(exemptions())
        .containsExactlyEntriesOf(Map.of(List.of("flying_player", "trusted_floating"), 2L));
    assertThat(loggedExemptions()).isEqualTo(1);
    assertThat(loggedText()).contains("exemption=trusted_floating");

    now.set(BLAST.plusSeconds(10));
    var secondEpisode = kick(regular, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(secondEpisode);
    assertThat(secondEpisode.isCancelled()).isFalse();
    assertThat(evidence.snapshot(JAVA).summary(now.get())).startsWith("exemptionDenied=no_tokens");
  }

  @Test
  void aNewPlayersFloatingKickRecordsWhyItWasNotForgiven() {
    var newcomer = player(JAVA, "world");
    when(newcomer.getStatistic(Statistic.PLAY_ONE_MINUTE)).thenReturn(TICKS_PER_HOUR);
    var kick = kick(newcomer, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(kick);

    assertThat(kick.isCancelled()).isFalse();
    assertThat(exemptions()).isEmpty();
    assertThat(evidence.snapshot(JAVA).summary(now.get()))
        .startsWith("exemptionDenied=below_threshold");
  }

  @Test
  void aMovementFindingStopsForgivingEvenAVeteran() {
    var veteran = player(JAVA, "world");
    when(veteran.getStatistic(Statistic.PLAY_ONE_MINUTE)).thenReturn(500 * TICKS_PER_HOUR);
    exemptions.movementFinding(JAVA, BLAST);

    now.set(BLAST.plusSeconds(30));
    var kick = kick(veteran, PlayerKickEvent.Cause.FLYING_PLAYER);
    listener.onKick(kick);

    assertThat(kick.isCancelled()).isFalse();
    assertThat(exemptions()).isEmpty();
    assertThat(evidence.snapshot(JAVA).summary(now.get()))
        .startsWith("exemptionDenied=movement_finding");
  }

  private Player player(UUID uuid, String worldName) {
    var world = mock(World.class);
    when(world.getName()).thenReturn(worldName);
    var player = mock(Player.class);
    when(player.getUniqueId()).thenReturn(uuid);
    when(player.getName()).thenReturn(uuid.equals(BEDROCK) ? ".Faiku9646" : "Builder");
    when(player.getWorld()).thenReturn(world);
    when(player.getLocation()).thenReturn(new Location(world, 325.0, 64.0, 512.0));
    evidence.onJoin(new PlayerJoinEvent(player, Component.empty()));
    return player;
  }

  private static PlayerKickEvent kick(Player player, PlayerKickEvent.Cause cause) {
    return new PlayerKickEvent(player, Component.text("kicked"), Component.empty(), cause);
  }

  private static EntityDamageEvent damage(Player player, EntityDamageEvent.DamageCause cause) {
    var event = mock(EntityDamageEvent.class);
    when(event.getEntity()).thenReturn(player);
    when(event.getCause()).thenReturn(cause);
    return event;
  }

  private Map<List<String>, Long> exemptions() {
    return metrics.counters().stream()
        .filter(counter -> counter.name().equals(KickExemptionListener.EXEMPTIONS))
        .findFirst()
        .orElseThrow()
        .values();
  }

  private String loggedText() {
    return mockingDetails(logger).getInvocations().stream()
        .filter(call -> call.getMethod().getName().equals("info"))
        .map(call -> {
          var args = call.getArguments();
          var rest = java.util.Arrays.copyOfRange(args, 1, args.length);
          return org.slf4j.helpers.MessageFormatter.arrayFormat(String.valueOf(args[0]), rest)
              .getMessage();
        })
        .collect(java.util.stream.Collectors.joining("\n"));
  }

  private long loggedExemptions() {
    return mockingDetails(logger).getInvocations().stream()
        .filter(call -> call.getMethod().getName().equals("info"))
        .filter(call -> String.valueOf(call.getArguments()[0]).startsWith("kick-exempted"))
        .count();
  }
}
