package com.shepherdjerred.thestorm.snd;

import static com.shepherdjerred.thestorm.snd.SndHarness.messages;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.snd.adapter.db.JooqMatchStore;
import com.shepherdjerred.thestorm.snd.adapter.record.Retention;
import com.shepherdjerred.thestorm.snd.app.ActionRefusal;
import com.shepherdjerred.thestorm.snd.app.PayoutService;
import com.shepherdjerred.thestorm.snd.app.Pseudonyms;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.snd.domain.match.Outcome;
import com.shepherdjerred.thestorm.snd.domain.record.MatchRecord;
import com.shepherdjerred.thestorm.snd.domain.record.RecordCodec;
import com.shepherdjerred.thestorm.snd.domain.record.RecordEnd;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Map;
import java.util.zip.GZIPInputStream;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Whole matches on MockBukkit: bots fill the countdown, a human arms a bomb through the real
 * listener and a bot defuses it through the actions port, the rules' damage replaces vanilla's, a
 * win pays through the outbox and writes a decodable recording, and a match with no humans left is
 * stopped unpaid.
 */
final class SndMatchFlowTest {

  /**
   * Taps one server tick apart, enough to finish a one-person, nine-second arm or defuse at the tap
   * credit. A tap earns a slice of the clock however fast it comes, so mashing keeps these flows
   * short. Holding is the fast path; MockBukkit cannot ray-trace a held aim, so the domain tests
   * cover it.
   */
  private static final int TAPS_TO_FUSE = 60;

  private static final Duration TAP_GAP = Duration.ofMillis(50);

  @TempDir Path directory;
  private @Nullable SndHarness running;

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  private SndHarness harness() {
    return requireNonNull(running);
  }

  private SndHarness start() {
    running = SndHarness.start(directory);
    return running;
  }

  private TeamColor teamOf(PlayerMock player) {
    return harness().combatant(player).team().orElseThrow();
  }

  private static TeamColor enemyOf(TeamColor team) {
    return team == TeamColor.RED ? TeamColor.BLUE : TeamColor.RED;
  }

  private static String bombOf(TeamColor team) {
    return team == TeamColor.RED ? "red-1" : "blue-1";
  }

  private Location bombBlock(String bombId) {
    var site = harness().snapshot().bomb(bombId).orElseThrow().position();
    return new Location(harness().rwf, site.x(), site.y(), site.z());
  }

  /** A living bot on {@code team}, with its id. */
  private BotOn botOn(TeamColor team) {
    for (var bot : harness().bots.spawned()) {
      var view = harness().snapshot().combatant(harness().bots.idOf(bot).orElseThrow());
      if (view.isPresent()
          && view.orElseThrow().alive()
          && view.orElseThrow().team().filter(team::equals).isPresent()) {
        return new BotOn(harness().bots.idOf(bot).orElseThrow(), bot);
      }
    }
    throw new AssertionError("no living bot on " + team);
  }

  private record BotOn(CombatantId.Bot id, PlayerMock entity) {}

  @Test
  void aHumanArmsABombThroughTheListenerAndABotDefusesItThroughTheActions() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);

    assertThat(harness.bots.spawned()).hasSize(7);
    assertThat(harness.snapshot().combatants()).hasSize(8);
    assertThat(alice.getInventory().getItem(1)).isNotNull();
    assertThat(requireNonNull(alice.getInventory().getItem(1)).getType())
        .isEqualTo(Material.IRON_SWORD);
    var enemy = enemyOf(teamOf(alice));
    var bombId = bombOf(enemy);
    var block = bombBlock(bombId);
    alice.teleport(block.clone().add(1.5, 0, 0.5));
    alice.getInventory().setHeldItemSlot(0);
    var fuse = requireNonNull(alice.getInventory().getItem(0));

    // Arming alone takes nine seconds of clicks no more than 750 ms apart.
    for (var i = 0; i < TAPS_TO_FUSE && !armed(bombId); i++) {
      harness
          .server
          .getPluginManager()
          .callEvent(
              new PlayerInteractEvent(
                  alice, Action.RIGHT_CLICK_BLOCK, fuse, block.getBlock(), BlockFace.UP));
      harness.tick(TAP_GAP);
    }

    assertThat(armed(bombId)).isTrue();
    assertThat(block.getBlock().getType()).isEqualTo(Material.AIR);
    assertThat(harness.rwf.getEntitiesByClass(TNTPrimed.class)).hasSize(1);
    // Armed TNT floats on its site: no gravity and no spawn push, or nobody could reach it.
    var armedTnt = harness.rwf.getEntitiesByClass(TNTPrimed.class).iterator().next();
    assertThat(armedTnt.hasGravity()).isFalse();
    assertThat(armedTnt.getVelocity().lengthSquared()).isZero();

    // The owners defuse it: a bot on that team, through the actions port, within reach.
    var defuser = botOn(enemy);
    defuser.entity().teleport(block.clone().add(-1.5, 0, 0.5));
    for (var i = 0; i < TAPS_TO_FUSE && armed(bombId); i++) {
      assertThat(harness.actions().clickBomb(defuser.id(), bombId)).isEmpty();
      harness.tick(TAP_GAP);
    }

    assertThat(armed(bombId)).isFalse();
    assertThat(block.getBlock().getType()).isEqualTo(Material.TNT);
    assertThat(harness.rwf.getEntitiesByClass(TNTPrimed.class)).isEmpty();
    var far = botOn(enemy);
    far.entity().teleport(new Location(harness.rwf, 31.5, 65, 31.5));
    assertThat(harness.actions().clickBomb(far.id(), bombId))
        .contains(ActionRefusal.BOMB_OUT_OF_REACH);
  }

  private boolean armed(String bombId) {
    return harness().snapshot().bomb(bombId).orElseThrow().state()
        instanceof MatchSnapshot.BombView.State.Armed;
  }

  @Test
  void theRulesDamageReplacesVanillaDamageAndTheHitWindowHolds() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var attacker = botOn(enemyOf(teamOf(alice)));
    alice.teleport(new Location(harness.rwf, 31.5, 65, 20.5));
    attacker.entity().teleport(new Location(harness.rwf, 31.5, 65, 22.5));
    attacker.entity().setRotation(180, 0);
    alice.setHealth(20);

    // The server reports a hit for its own amount; the listener cancels it and applies the rules'.
    var vanilla = alice.simulateDamage(6, attacker.entity());

    // Trooper's Sharpness I iron sword: (2 + 4 + 1.25) x (1 - 15 / 25) against full iron.
    assertThat(vanilla.isCancelled()).isTrue();
    assertThat(alice.getHealth()).isCloseTo(20 - 2.9, within(0.001));
    assertThat(alice.getMaximumNoDamageTicks()).isZero();
    assertThat(alice.getNoDamageTicks()).isZero();
    assertThat(harness.actions().melee(attacker.id(), new CombatantId.Human(alice.getUniqueId())))
        .as("inside the hit window a hit of the same strength is refused")
        .contains(ActionRefusal.HIT_WINDOW);
    var friend = botOn(teamOf(alice));
    assertThat(harness.actions().melee(friend.id(), new CombatantId.Human(alice.getUniqueId())))
        .contains(ActionRefusal.SAME_TEAM);
    var farAway = botOn(enemyOf(teamOf(alice)));
    farAway.entity().teleport(new Location(harness.rwf, 60.5, 65, 60.5));
    assertThat(harness.actions().melee(farAway.id(), new CombatantId.Human(alice.getUniqueId())))
        .contains(ActionRefusal.OUT_OF_REACH);
    attacker.entity().teleport(new Location(harness.rwf, 31.5, 65, 22.5, 180, 0));
    SndHarness.elapseHitWindow(alice);
    assertThat(harness.actions().melee(attacker.id(), new CombatantId.Human(alice.getUniqueId())))
        .as("the same hit lands once the match's hit window expires")
        .isEmpty();
    assertThat(alice.getHealth()).isCloseTo(20 - 2 * 2.9, within(0.001));
  }

  @Test
  void meleeReachesTheHitboxEdgeAndRequiresFacingTheTarget() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var attacker = botOn(enemyOf(teamOf(alice)));
    alice.teleport(new Location(harness.rwf, 31.5, 65, 19.3));
    attacker.entity().teleport(new Location(harness.rwf, 31.5, 65, 22.5, 180, 0));
    var human = new CombatantId.Human(alice.getUniqueId());
    assertThat(harness.actions().melee(attacker.id(), human)).isEmpty();
    assertThat(alice.getHealth()).isLessThan(20);
    attacker.entity().setRotation(0, 0);
    assertThat(harness.actions().melee(attacker.id(), human)).contains(ActionRefusal.OUT_OF_REACH);
  }

  @Test
  void aWinPaysThroughTheOutboxWritesARecordingAndResetsTheMap() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var matchId = harness.snapshot().matchId();
    var enemy = enemyOf(teamOf(alice));
    harness.tick(Duration.ofSeconds(61));

    for (var bot : harness.bots.spawned()) {
      var view = harness.snapshot().combatant(harness.bots.idOf(bot).orElseThrow()).orElseThrow();
      if (view.team().filter(enemy::equals).isPresent()) {
        bot.setHealth(0);
      }
    }
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.ENDED);

    assertThat(harness.snapshot().outcome()).contains(new Outcome.Winner(teamOf(alice)));
    harness.until(() -> !harness.wallets.receipts().isEmpty());
    var receipt = harness.wallets.receipts().getFirst();
    assertThat(receipt.amount())
        .as("snd.yml's 10 for a win x (0.6 + 0.4 / 8), rounded, in Red Warfare credits")
        .isEqualTo(Money.sndCredits(7));
    assertThat(harness.wallets.held(new AccountId.Player(alice.getUniqueId()), CurrencyId.CRYSTALS))
        .isEqualTo(Money.crystals(0));
    assertThat(receipt.reason()).isEqualTo(PayoutService.reason(matchId, MatchStore.Outcome.WIN));
    var store = new JooqMatchStore(harness.database);
    harness.until(() ->
        store.players(matchId).join().stream()
            .anyMatch(row -> row.status() == MatchStore.PayoutStatus.PAID));
    assertThat(store.players(matchId).join())
        .singleElement()
        .satisfies(row -> {
          assertThat(row.player()).isEqualTo(alice.getUniqueId());
          assertThat(row.outcome()).isEqualTo(MatchStore.Outcome.WIN);
          assertThat(row.creditsOwed()).isEqualTo(7);
        });

    harness.tick(Duration.ofSeconds(16));
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.LOBBY);
    assertThat(harness.bots.spawned()).isEmpty();
    assertThat(alice.getWorld()).isEqualTo(harness.overworld);
    assertThat(harness.snapshot().matchId()).isNotEqualTo(matchId);

    var files = Retention.list(directory.resolve("rwf-recordings"));
    assertThat(files).hasSize(1);
    var text = decompress(files.getFirst());
    var record =
        switch (RecordCodec.decode(text)) {
          case Result.Ok<MatchRecord, RecordCodec.Problem>(var value) -> value;
          case Result.Err<MatchRecord, RecordCodec.Problem>(var problem) ->
              throw new AssertionError(problem);
        };
    var pseudonym = new Pseudonyms(SndHarness.SALT).of(alice.getUniqueId());
    assertThat(record.header().matchId()).isEqualTo(matchId);
    assertThat(record.header().roster()).hasSize(8);
    assertThat(record.header().roster()).filteredOn(entry -> !entry.bot()).hasSize(1);
    assertThat(record.end().reason()).isEqualTo(RecordEnd.Reason.LAST_TEAM_STANDING);
    assertThat(record.end().payouts()).containsEntry(pseudonym, 7L);
    assertThat(record.frames()).isNotEmpty();
    assertThat(record.events()).anyMatch(event -> event.kind().equals("died"));
    assertThat(text).doesNotContain("Alice").doesNotContain(alice.getUniqueId().toString());
  }

  @Test
  void aDeadMemberWatchesFromTheSpectatorPointAfterRespawning() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var victim = botOn(enemyOf(teamOf(alice)));

    victim.entity().setHealth(0);
    harness.until(() -> !harness.snapshot().combatant(victim.id()).orElseThrow().alive());
    victim.entity().respawn();
    harness.until(() -> victim.entity().getGameMode() == GameMode.SPECTATOR);

    assertThat(victim.entity().getLocation().getY()).isEqualTo(76);
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
  }

  @Test
  void aBombVictimSpectatesFromTheSpectatorPointAfterRespawning() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var enemy = enemyOf(teamOf(alice));
    var victim = botOn(enemy);
    var bombId = bombOf(enemy);
    var block = bombBlock(bombId);
    alice.teleport(block.clone().add(1.5, 0, 0.5));
    alice.getInventory().setHeldItemSlot(0);
    var fuse = requireNonNull(alice.getInventory().getItem(0));
    for (var i = 0; i < TAPS_TO_FUSE && !armed(bombId); i++) {
      harness
          .server
          .getPluginManager()
          .callEvent(
              new PlayerInteractEvent(
                  alice, Action.RIGHT_CLICK_BLOCK, fuse, block.getBlock(), BlockFace.UP));
      harness.tick(TAP_GAP);
    }
    assertThat(armed(bombId)).isTrue();

    // The bomb's Spectate reaches the runner before its Kill: the victim must still die once and
    // only then watch from the spectator point, never be killed as a spectator.
    harness.tick(Duration.ofSeconds(61));
    harness.until(() -> !harness.snapshot().combatant(victim.id()).orElseThrow().alive());
    assertThat(victim.entity().isDead()).isTrue();
    victim.entity().respawn();
    harness.until(() -> victim.entity().getGameMode() == GameMode.SPECTATOR);

    assertThat(victim.entity().getWorld()).isEqualTo(harness.rwf);
    assertThat(victim.entity().getLocation().getY()).isEqualTo(76);
  }

  @Test
  void aLiveMatchWithNoHumansLeftIsStoppedUnpaidAndBotsLeave() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var matchId = harness.snapshot().matchId();

    alice.performCommand("snd leave");
    assertThat(alice.getWorld()).isEqualTo(harness.overworld);
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
    // The abort clock starts at the first tick without humans.
    harness.ticks(1);
    harness.tick(Duration.ofSeconds(29));
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
    harness.tick(Duration.ofSeconds(2));
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.LOBBY);

    assertThat(harness.bots.spawned()).isEmpty();
    assertThat(harness.wallets.receipts()).isEmpty();
    var store = new JooqMatchStore(harness.database);
    harness.until(() -> !store.players(matchId).join().isEmpty());
    assertThat(store.players(matchId).join())
        .singleElement()
        .satisfies(row -> {
          assertThat(row.outcome()).isEqualTo(MatchStore.Outcome.STOPPED);
          assertThat(row.status()).isEqualTo(MatchStore.PayoutStatus.NONE);
        });
    assertThat(store.unpaid().join()).isEmpty();
  }

  @Test
  void botsNeverKeepACountdownAliveWithoutHumans() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    harness.letBotsArrive();
    assertThat(harness.bots.spawned()).hasSize(7);

    alice.performCommand("snd leave");
    harness.ticks(2);

    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LOBBY);
    assertThat(harness.snapshot().combatants()).isEmpty();
    assertThat(harness.bots.spawned()).isEmpty();
  }

  @Test
  void draftedBotsWalkInOneByOneDuringTheCountdown() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);

    assertThat(harness.bots.spawned()).as("nobody is in at once").isEmpty();
    assertThat(harness.bots.drafted()).isEqualTo(7);
    var counts = new ArrayList<Integer>();
    for (var second = 0; second < 54; second++) {
      harness.tick(Duration.ofSeconds(1));
      counts.add(harness.bots.spawned().size());
    }

    assertThat(counts).isSorted();
    assertThat(counts.get(44))
        .as("all bots arrive in the first half of the countdown")
        .isEqualTo(7);
    assertThat(counts.getLast()).isEqualTo(7);
    assertThat(counts.stream().distinct().count())
        .as("they arrive at several different moments")
        .isGreaterThan(3);
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.COUNTDOWN);
    assertThat(messages(alice)).noneMatch(message -> message.contains("Bot1 joined the match"));
  }

  @Test
  void failedBotArrivalsReleaseTheirDraftsBeforeTheNextMatch() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.bots.failNextSpawns(1);
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    harness.letBotsArrive();

    assertThat(harness.bots.spawned()).hasSize(6);
    assertThat(harness.bots.drafted()).as("failed arrivals release their reserved bodies").isZero();
    assertThat(harness.snapshot().combatants()).hasSize(7);

    alice.performCommand("snd leave");
    harness.ticks(2);
    assertThat(harness.bots.spawned()).isEmpty();
    assertThat(harness.bots.drafted()).isZero();
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    harness.letBotsArrive();
    assertThat(harness.bots.spawned()).hasSize(7);
    assertThat(harness.bots.drafted()).isZero();
  }

  @Test
  void aThrowingBotSpawnReleasesOnlyItsDraftAndPreservesTheFailure() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    var failure = new IllegalStateException("synthetic Citizens spawn refusal");
    harness.bots.throwOnNextSpawn(failure);
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);

    assertThatThrownBy(harness::letBotsArrive).isSameAs(failure);
    assertThat(harness.bots.drafted()).as("only the failed arrival is released").isEqualTo(6);
    assertThat(harness.bots.spawned()).isEmpty();
    harness.disable();
    assertThat(harness.bots.drafted()).isZero();
  }

  @Test
  void botsStillOnTheirWayAreReleasedWhenTheCountdownStops() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    harness.tick(Duration.ofSeconds(1));

    alice.performCommand("snd leave");
    harness.ticks(2);
    harness.tick(Duration.ofSeconds(60));

    assertThat(harness.bots.spawned()).isEmpty();
    assertThat(harness.bots.drafted()).isZero();
    assertThat(harness.snapshot().combatants()).isEmpty();
  }

  @Test
  void aLoneHumanWinsTheInstantTheMatchStartsAndTheLobbyReopens() {
    running = SndHarness.prepare(directory).enable(directory, false, Map.of());
    var harness = harness();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    var matchId = harness.snapshot().matchId();
    SndHarness.messages(alice);

    // Going live with nobody on the other team ends the match in the same tick.
    harness.tick(Duration.ofSeconds(91));

    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.ENDED);
    assertThat(harness.snapshot().outcome()).contains(new Outcome.Winner(teamOf(alice)));
    assertThat(SndHarness.messages(alice)).anyMatch(m -> m.contains("Team wins!"));
    var store = new JooqMatchStore(harness.database);
    harness.until(() -> !store.players(matchId).join().isEmpty());
    assertThat(store.players(matchId).join())
        .singleElement()
        .satisfies(row -> {
          assertThat(row.outcome()).isEqualTo(MatchStore.Outcome.WIN);
          assertThat(row.creditsOwed()).as("shorter than minMatchLength").isZero();
          assertThat(row.status()).isEqualTo(MatchStore.PayoutStatus.NONE);
        });
    assertThat(harness.wallets.receipts()).isEmpty();

    harness.tick(Duration.ofSeconds(16));
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.LOBBY);

    assertThat(harness.snapshot().matchId()).isNotEqualTo(matchId);
    assertThat(harness.snapshot().combatants()).isEmpty();
    assertThat(alice.getWorld()).isEqualTo(harness.overworld);
    assertThat(harness.rwf.getBlockAt(55, 65, 31).getType())
        .as("blue bomb back")
        .isEqualTo(Material.TNT);
  }

  @Test
  void theLobbyAcceptsPlayersAgainAfterAnInstantEnd() {
    running = SndHarness.prepare(directory).enable(directory, false, Map.of());
    var harness = harness();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    harness.tick(Duration.ofSeconds(91));
    harness.tick(Duration.ofSeconds(16));
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.LOBBY);
    harness.until(() -> !harness.inMatch(alice));
    // The restore is proven from saved player data; a join asked for meanwhile goes ahead once it
    // is, with no new login.
    alice.performCommand("snd join");
    harness.until(() -> harness.inMatch(alice));
    harness.until(() -> alice.getWorld().equals(harness.lobbyWorld));
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);

    assertThat(harness.snapshot().combatants()).hasSize(1);
    assertThat(alice.getWorld()).isEqualTo(harness.lobbyWorld);
  }

  @Test
  void anAfkHumanIsChargedDespiteEquivalentWrappedYawUpdates() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    var account = new AccountId.Player(alice.getUniqueId());
    harness.wallets.hold(account, Money.sndCredits(5));
    harness.goLiveIdle(alice);
    var from = alice.getLocation();
    from.setYaw(260.90973f);
    var normalized = from.clone();
    normalized.setYaw(-99.09027f);
    harness.server.getPluginManager().callEvent(new PlayerMoveEvent(alice, from, normalized));
    harness.server.getPluginManager().callEvent(new PlayerMoveEvent(alice, normalized, from));
    var matchId = harness.snapshot().matchId();
    var enemy = enemyOf(teamOf(alice));
    harness.tick(Duration.ofSeconds(61));

    for (var bot : harness.bots.spawned()) {
      var view = harness.snapshot().combatant(harness.bots.idOf(bot).orElseThrow()).orElseThrow();
      if (view.team().filter(enemy::equals).isPresent()) {
        bot.setHealth(0);
      }
    }
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.ENDED);
    harness.until(() -> !harness.wallets.receipts().isEmpty());

    assertThat(harness.wallets.receipts())
        .singleElement()
        .satisfies(receipt -> {
          assertThat(receipt.from()).isEqualTo(account);
          assertThat(receipt.to()).isEqualTo(new AccountId.Server());
          assertThat(receipt.amount()).isEqualTo(Money.sndCredits(2));
          assertThat(receipt.reason())
              .isEqualTo(PayoutService.reason(matchId, MatchStore.Outcome.AFK));
        });
    var store = new JooqMatchStore(harness.database);
    harness.until(() ->
        store.players(matchId).join().stream()
            .anyMatch(row -> row.status() == MatchStore.PayoutStatus.PAID));
    assertThat(store.players(matchId).join())
        .singleElement()
        .satisfies(row -> {
          assertThat(row.outcome()).isEqualTo(MatchStore.Outcome.AFK);
          assertThat(row.currency()).isEqualTo(CurrencyId.SND_CREDITS);
          assertThat(row.creditsOwed()).isEqualTo(-2);
          assertThat(row.creditsPaid()).isEqualTo(-2);
        });
    assertThat(harness.wallets.held(account, CurrencyId.SND_CREDITS))
        .isEqualTo(Money.sndCredits(3));
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(SndHarness.messages(alice));
      return seen.stream().anyMatch(m -> m.contains("you earned nothing and 2 credits were taken"));
    });
    assertThat(seen).noneMatch(m -> m.contains("You earned"));
  }

  @Test
  void aBombKillCountsOneDeath() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var matchId = harness.snapshot().matchId();
    var own = teamOf(alice);
    var bombId = bombOf(own);
    var block = bombBlock(bombId);
    var armer = botOn(enemyOf(own));
    armer.entity().teleport(block.clone().add(1.5, 0, 0.5));
    for (var i = 0; i < TAPS_TO_FUSE && !armed(bombId); i++) {
      assertThat(harness.actions().clickBomb(armer.id(), bombId)).isEmpty();
      harness.tick(TAP_GAP);
    }
    assertThat(armed(bombId)).isTrue();

    // The fuse runs out: everyone on the owning team dies, Alice among them.
    for (var i = 0; i < 62 && harness.combatant(alice).alive(); i++) {
      harness.tick(Duration.ofSeconds(1));
    }

    assertThat(harness.combatant(alice).alive()).isFalse();
    assertThat(alice.isDead()).isTrue();
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.ENDED);
    var store = new JooqMatchStore(harness.database);
    harness.until(() -> !store.players(matchId).join().isEmpty());
    assertThat(store.players(matchId).join())
        .singleElement()
        .satisfies(row -> {
          assertThat(row.deaths()).isEqualTo(1);
          assertThat(row.outcome()).isEqualTo(MatchStore.Outcome.LOSE);
        });
  }

  @Test
  void aBotsKillIsCreditedOnceEvenWhenTheDeathIsRaisedTwice() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var attacker = botOn(enemyOf(teamOf(alice)));
    var deaths = new ArrayList<MatchEvent.Died>();
    harness
        .events()
        .subscribe(notification -> {
          if (notification.event() instanceof MatchEvent.Died died) {
            deaths.add(died);
          }
        });
    alice.teleport(new Location(harness.rwf, 31.5, 65, 20.5));
    attacker.entity().teleport(new Location(harness.rwf, 31.5, 65, 22.5));

    // The bot is not an online player: the kill must still be credited through its entity UUID.
    // (MockBukkit's damage(amount, source) skips the by-entity event, so the hit is simulated, and
    // its scheduler does not age entities, so each victim is ticked through the hit window.)
    for (var i = 0; i < 40 && harness.combatant(alice).alive(); i++) {
      SndHarness.elapseHitWindow(alice);
      alice.simulateDamage(6, attacker.entity());
      harness.tick(Duration.ofSeconds(1));
    }
    assertThat(harness.combatant(alice).alive()).isFalse();
    // A player NPC can raise its death twice; the second must not count again.
    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerDeathEvent(
                alice,
                DamageSource.builder(DamageType.GENERIC).build(),
                new ArrayList<>(),
                0,
                Component.empty(),
                false));

    assertThat(deaths)
        .singleElement()
        .satisfies(died -> assertThat(died.killer()).contains(attacker.id()));
  }

  @Test
  void matchesRunHumansOnlyWithoutABotRoster() {
    running = SndHarness.prepare(directory).enable(directory, false, Map.of());
    var harness = harness();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);

    assertThat(harness.snapshot().combatants()).hasSize(1);
    harness.server.dispatchCommand(harness.server.getConsoleSender(), "snd admin status");
    harness.server.dispatchCommand(harness.server.getConsoleSender(), "snd who");
  }

  @Test
  void theRewindClockSendsAPlayerBackAlongTheirTrail() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    alice.performCommand("snd kit rewind");
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.COUNTDOWN);
    harness.tick(Duration.ofSeconds(91));
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.LIVE);
    var id = new CombatantId.Human(alice.getUniqueId());
    assertThat(harness.actions().useRewind(id))
        .as("on cooldown as the match starts")
        .contains(ActionRefusal.COOLING_DOWN);
    var origin = new Location(harness.rwf, 31.5, 65, 20.5);
    alice.teleport(origin);
    harness.ticks(10);
    harness.tick(Duration.ofSeconds(31));
    alice.teleport(new Location(harness.rwf, 31.5, 65, 40.5));
    harness.ticks(10);

    assertThat(harness.actions().useRewind(id)).isEmpty();

    assertThat(alice.getLocation().getZ()).isEqualTo(20.5);
    assertThat(alice.getLocation().getX()).isEqualTo(31.5);
    assertThat(harness.actions().useRewind(id)).contains(ActionRefusal.COOLING_DOWN);
  }

  private static String decompress(Path file) {
    try (var in = new GZIPInputStream(Files.newInputStream(file))) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
