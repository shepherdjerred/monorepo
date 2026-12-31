package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.arena.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.arena.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.arena.testing.Samples.DAVE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.RewardPayer;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Payment;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.domain.arena.ArenaDefinition;
import com.shepherdjerred.thestorm.arena.domain.game.ArenaGame;
import com.shepherdjerred.thestorm.arena.domain.game.GameEffect;
import com.shepherdjerred.thestorm.arena.domain.game.GameError;
import com.shepherdjerred.thestorm.arena.domain.game.GameEvent;
import com.shepherdjerred.thestorm.arena.domain.geometry.Spot;
import com.shepherdjerred.thestorm.arena.domain.kit.ArenaClass;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import com.shepherdjerred.thestorm.arena.testing.Samples;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * What a finished Colosseum run reports. The sample arena has a boss on waves 2 and 4 (the last),
 * pays 100 crystals per boss up to 150 a run, and has a 5-crystal daily bonus on wave 2.
 */
final class ColosseumRunTest {

  private final RunFixture fixture = new RunFixture();
  private final RewardPayer payer = mock(RewardPayer.class);
  private final GameRunner runner = runner();
  private final CarePackageListener listener =
      new CarePackageListener(RunFixture.arenas(runner), mock(Keys.class));

  private GameRunner runner() {
    var arena = fixture.server.addSimpleWorld("arena");
    var spot = new Spot(0, 64, 0, 0, 0);
    var definition = mock(ArenaDefinition.class);
    when(definition.id()).thenReturn("colosseum");
    when(definition.lobby()).thenReturn(spot);
    when(definition.spectator()).thenReturn(spot);
    when(definition.playerSpawns()).thenReturn(List.of(spot, spot));
    when(fixture.world.world()).thenReturn(arena);
    when(fixture.world.definition()).thenReturn(definition);
    when(fixture.world.spawn(any())).thenReturn(true);
    when(fixture.world.spawnBoss(any(), any())).thenReturn(true);
    when(payer.pay(anyString(), any(), any()))
        .thenAnswer(call -> {
          var pay = call.<GameEffect.PayReward>getArgument(2);
          return paid(pay.player(), pay.crystals());
        });
    when(payer.daily(any(), anyLong(), any()))
        .thenAnswer(call -> paid(call.getArgument(0), call.getArgument(1)));
    var leaderboard = mock(LeaderboardStore.class);
    when(leaderboard.record(any())).thenReturn(CompletableFuture.completedFuture(null));
    var classes = mock(ClassBook.class);
    when(classes.require(anyString())).thenReturn(mock(ArenaClass.class));
    return new GameRunner(
        fixture.world,
        new GameRunner.Services(
            fixture.context,
            fixture.snapshots,
            mock(ItemFactory.class),
            classes,
            mock(Texts.class),
            payer,
            mock(MoneyFormatter.class),
            leaderboard,
            new ArenaEventHub(fixture.context),
            fixture.hub),
        ArenaGame.open(Samples.setup()));
  }

  private static CompletableFuture<Optional<Payment>> paid(UUID player, long crystals) {
    return CompletableFuture.completedFuture(
        Optional.of(new Payment(UUID.randomUUID(), player, crystals, "test")));
  }

  @AfterEach
  void close() {
    fixture.close();
  }

  private void on(GameEvent event) {
    assertThat(runner.handle(event)).as("%s", event).isEmpty();
  }

  private void arrive(Player player, String kit) {
    var id = player.getUniqueId();
    on(new GameEvent.Join(id, player.getName()));
    on(new GameEvent.PickClass(id, kit, true));
    on(new GameEvent.Ready(id));
  }

  /** {@code seconds} pass and nothing in the arena is alive. */
  private void quiet(long seconds) {
    fixture.clock.advance(Duration.ofSeconds(seconds));
    on(new GameEvent.Tick(fixture.clock.instant(), 0));
  }

  /** The gates open and wave 1 begins. */
  private void openGates() {
    quiet(1);
    quiet(10);
    quiet(5);
  }

  /** The current wave is cleared, and the next begins. */
  private void clearWave() {
    quiet(1);
    quiet(5);
  }

  private void kill(Player killer) {
    listener.onMobDeath(RunFixture.death(fixture.spawn(), killer));
  }

  private ArenaRun.Fighter fighter(UUID id) {
    return fixture.finished.getFirst().fighters().stream()
        .filter(f -> f.who().id().equals(id))
        .findFirst()
        .orElseThrow();
  }

  @Test
  void aWonRunCarriesEachFightersOwnNumbers() {
    var alice = fixture.player(ALICE, "Alice");
    var bob = fixture.player(BOB, "Bob");
    arrive(alice, "knight");
    arrive(bob, "archer");
    openGates();
    kill(alice);
    kill(alice);
    kill(bob);
    clearWave(); // wave 2, the first boss
    on(new GameEvent.Died(BOB));
    clearWave(); // pays Alice 100, and the 5-crystal daily bonus
    clearWave();
    kill(alice);
    quiet(1); // pays Alice up to the 150 cap, and wins

    assertThat(fixture.finished).hasSize(1);
    var run = fixture.finished.getFirst();
    assertThat(run.arena().id()).isEqualTo("colosseum");
    assertThat(run.arena().mode()).isEqualTo(ArenaRun.Mode.CLASSIC);
    assertThat(run.victory()).isTrue();
    assertThat(run.course().startedAt()).isEqualTo(Samples.T0.plusSeconds(11));
    assertThat(run.course().endedAt()).isEqualTo(fixture.clock.instant());
    assertThat(run.fighters())
        .containsExactlyInAnyOrder(
            new ArenaRun.Fighter(
                new ArenaRun.Who(ALICE, "Alice", Optional.of("knight")),
                new ArenaRun.Combat(4, 3, Map.of()),
                new ArenaRun.Earned(155, 1, 0, 0),
                ArenaRun.Progress.NONE),
            new ArenaRun.Fighter(
                new ArenaRun.Who(BOB, "Bob", Optional.of("archer")),
                new ArenaRun.Combat(2, 1, Map.of("unknown", 1)),
                new ArenaRun.Earned(0, 0, 0, 0),
                ArenaRun.Progress.NONE));
  }

  @Test
  void leavingEarlyKeepsWhatWasDoneWithoutADeath() {
    var alice = fixture.player(ALICE, "Alice");
    var bob = fixture.player(BOB, "Bob");
    var carol = fixture.player(CAROL, "Carol");
    arrive(alice, "knight");
    arrive(bob, "knight");
    arrive(carol, "knight");
    quiet(1);
    quiet(10);
    on(new GameEvent.Leave(CAROL)); // gone before wave 1, so she never played it
    quiet(5);
    kill(bob);
    on(new GameEvent.Disconnect(BOB));
    kill(bob); // an arrow lands after he is gone
    on(new GameEvent.Died(ALICE));

    assertThat(fixture.finished).hasSize(1);
    assertThat(fixture.finished.getFirst().victory()).isFalse();
    assertThat(fixture.finished.getFirst().fighters())
        .extracting(fighter -> fighter.who().id())
        .containsExactly(ALICE, BOB);
    assertThat(fighter(BOB).combat().kills()).isEqualTo(1);
    assertThat(fighter(BOB).combat().deaths()).isZero();
    assertThat(fighter(ALICE).combat().deaths()).isEqualTo(1);
  }

  @Test
  void lateArrivalsWatchersAndBotsAreNotFighters() {
    var alice = fixture.player(ALICE, "Alice");
    var bot = fixture.bot(BOB, "Bot");
    fixture.player(CAROL, "Carol");
    fixture.player(DAVE, "Dave");
    arrive(alice, "knight");
    arrive(bot, "knight");
    openGates();
    assertThat(runner.handle(new GameEvent.Join(CAROL, "Carol"))).contains(GameError.IN_PROGRESS);
    on(new GameEvent.Spectate(DAVE, "Dave"));
    kill(bot);
    on(new GameEvent.Died(BOB));
    on(new GameEvent.Died(ALICE));

    assertThat(fixture.finished.getFirst().fighters())
        .extracting(fighter -> fighter.who().id())
        .containsExactly(ALICE);
  }

  @Test
  void aStoppedRunReportsNothingAndTheNextStartsFromZero() {
    var alice = fixture.player(ALICE, "Alice");
    arrive(alice, "knight");
    openGates();
    kill(alice);
    on(new GameEvent.Stop());
    assertThat(fixture.finished).isEmpty();

    arrive(alice, "archer");
    openGates();
    on(new GameEvent.Died(ALICE));

    assertThat(fixture.finished).hasSize(1);
    assertThat(fighter(ALICE).who().arenaClass()).contains("archer");
    assertThat(fighter(ALICE).combat().kills()).isZero();
  }

  @Test
  void waitsForADailyBonusAndLeavesOutOneAlreadyClaimedToday() {
    var bonus = new CompletableFuture<Optional<Payment>>();
    when(payer.daily(any(), anyLong(), any())).thenReturn(bonus);
    var alice = fixture.player(ALICE, "Alice");
    arrive(alice, "knight");
    openGates();
    clearWave();
    clearWave();
    on(new GameEvent.Died(ALICE));
    assertThat(fixture.finished).isEmpty();

    bonus.complete(Optional.empty());

    assertThat(fixture.finished).hasSize(1);
    assertThat(fighter(ALICE).earned().crystals()).isEqualTo(100);
    assertThat(fighter(ALICE).earned().vaults()).isZero();
  }

  @Test
  void aPlayerResetAfterLeavingIsNotInTheRunTheyLeft() {
    var alice = fixture.player(ALICE, "Alice");
    var bob = fixture.player(BOB, "Bob");
    arrive(alice, "knight");
    arrive(bob, "knight");
    openGates();
    on(new GameEvent.Disconnect(BOB));
    runner.counter().forget(BOB);
    on(new GameEvent.Died(ALICE));

    assertThat(List.copyOf(fixture.finished.getFirst().fighters()))
        .extracting(fighter -> fighter.who().id())
        .containsExactly(ALICE);
  }
}
