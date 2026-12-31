package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.arena.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.arena.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.arena.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockConstruction;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress;
import com.shepherdjerred.thestorm.arena.domain.game.GameError;
import com.shepherdjerred.thestorm.arena.domain.game.GameEvent;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalMapContent;
import com.shepherdjerred.thestorm.arena.domain.wave.WaveTable;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.WorldCreator;
import org.bukkit.block.BlockFace;
import org.bukkit.block.Sign;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.BoundingBox;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockbukkit.mockbukkit.block.BlockMock;
import org.mockbukkit.mockbukkit.world.WorldMock;
import org.mockito.Answers;

/** What a finished Settlement or Rustworks run reports, on the maps and rules the server ships. */
final class SurvivalRunTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/arena");
  private static final double LETHAL = 1000;

  private final RunFixture fixture = new RunFixture();

  @AfterEach
  void close() {
    fixture.close();
  }

  private static SurvivalContent content(String map) {
    var rules = ConfigFiles.load(SHIPPED.resolve("survival.yml"), SurvivalContent.class);
    return map.equals("settlement")
        ? rules
        : ConfigFiles.load(SHIPPED.resolve("rustworks.yml"), SurvivalMapContent.class)
            .withRules(rules);
  }

  /** A world made of one block. */
  private static final class Terrain extends WorldMock {
    private final BlockMock block;

    Terrain(String name, BlockMock block) {
      super(new WorldCreator(name));
      this.block = block;
    }

    @Override
    public BlockMock getBlockAt(Location at) {
      return block;
    }

    @Override
    public boolean hasCollisionsIn(BoundingBox box) {
      return false;
    }
  }

  private SurvivalRunner runner(String map) {
    var content = content(map);
    // MockBukkit's own blocks have no collisions and its signs no wax, so every block is one that
    // can be stood on, walked through and written on.
    var block = mock(BlockMock.class, Answers.RETURNS_DEEP_STUBS);
    when(block.getState()).thenReturn(mock(Sign.class, Answers.RETURNS_DEEP_STUBS));
    when(block.getType()).thenReturn(Material.STONE);
    when(block.isPassable()).thenReturn(true);
    when(block.isCollidable()).thenReturn(true);
    when(block.getRelative(any(BlockFace.class))).thenReturn(block);
    var terrain = new Terrain(map, block);
    fixture.server.addWorld(terrain);
    when(fixture.world.definition()).thenReturn(content.arena());
    when(fixture.world.world()).thenReturn(terrain);
    when(fixture.world.contains(any(Location.class))).thenReturn(true);
    when(fixture.world.block(any())).thenReturn(block);
    when(fixture.world.enemies()).thenAnswer(_ -> List.copyOf(fixture.mobs));
    when(fixture.world.spawnAt(any(), any(), anyBoolean()))
        .thenAnswer(_ -> Optional.of(List.<LivingEntity>of(fixture.spawn())));
    var waves = mock(WaveTable.class);
    when(waves.entities(anyString())).thenReturn(1);
    var progress = mock(SurvivalProgress.class);
    when(progress.xp(any())).thenReturn(CompletableFuture.completedFuture(5000L));
    when(progress.tips(any()))
        .thenReturn(CompletableFuture.completedFuture(new SurvivalProgress.Tips(Set.of(), false)));
    when(progress.credit(any())).thenReturn(CompletableFuture.completedFuture(5000L));
    var leaderboard = mock(LeaderboardStore.class);
    when(leaderboard.record(any())).thenReturn(CompletableFuture.completedFuture(null));
    // MockBukkit has no sidebar scores or sight lines; the display is not under test.
    try (var _ = mockConstruction(SurvivalHud.class);
        var _ = mockConstruction(SurvivalPresentation.class)) {
      return new SurvivalRunner(
          fixture.world,
          content,
          new SurvivalRunner.Services(
              fixture.context,
              fixture.snapshots,
              new Keys(fixture.context.plugin()),
              waves,
              progress,
              leaderboard,
              _ -> CompletableFuture.completedFuture(true),
              Optional.empty(),
              fixture.hub));
    }
  }

  private static void on(SurvivalRunner runner, GameEvent event) {
    assertThat(runner.handle(event)).as("%s", event).isEmpty();
  }

  private static void arrive(SurvivalRunner runner, Player player, String kit) {
    on(runner, new GameEvent.Join(player.getUniqueId(), player.getName()));
    on(runner, new GameEvent.PickClass(player.getUniqueId(), kit, true));
  }

  private void start(SurvivalRunner runner) {
    on(runner, new GameEvent.ForceStart(fixture.clock.instant()));
    runner.tick();
    assertThat(runner.running()).isTrue();
  }

  private static void kill(SurvivalRunner runner, LivingEntity mob, Player... hitters) {
    for (var hitter : hitters) {
      runner.combat().hit(mob, hitter);
    }
    new SurvivalListener(RunFixture.arenas(runner))
        .death(RunFixture.death(mob, hitters[hitters.length - 1]));
  }

  /** What the game itself put in {@code player}'s pack. */
  private static int emeralds(Player player) {
    return player.getInventory().all(Material.EMERALD).values().stream()
        .mapToInt(ItemStack::getAmount)
        .sum();
  }

  private ArenaRun.Fighter fighter(UUID id) {
    return fixture.finished.getFirst().fighters().stream()
        .filter(f -> f.who().id().equals(id))
        .findFirst()
        .orElseThrow();
  }

  @ParameterizedTest
  @ValueSource(strings = {"settlement", "rustworks"})
  void aFinishedRunCarriesEachFightersOwnNumbers(String map) {
    var runner = runner(map);
    var alice = fixture.player(ALICE, "Alice");
    var bob = fixture.player(BOB, "Bob");
    arrive(runner, alice, "medic");
    arrive(runner, bob, "ranger");
    start(runner);
    while (fixture.mobs.size() < 4) {
      fixture.clock.advance(Duration.ofSeconds(1));
      runner.tick();
    }
    runner.combat().doubleEmeralds(true); // a double-emeralds pickup, which leaves XP alone
    var horde = List.copyOf(fixture.mobs);
    kill(runner, horde.get(0), alice, bob); // both hit it, so both are credited
    kill(runner, horde.get(1), alice);
    kill(runner, horde.get(2), alice);
    assertThat(emeralds(alice)).isEqualTo(6);
    assertThat(emeralds(bob)).isEqualTo(2);
    assertThat(fixture.finished).isEmpty();

    runner.hurt(bob, LETHAL, "zombie");
    runner.revivePlayer(bob, 8);
    runner.hurt(bob, LETHAL, "zombie");
    runner.hurt(alice, LETHAL, "zombie"); // nobody is left standing

    assertThat(fixture.finished).hasSize(1);
    var run = fixture.finished.getFirst();
    assertThat(run.arena().id()).isEqualTo(map);
    assertThat(run.arena().mode()).isEqualTo(ArenaRun.Mode.SURVIVAL);
    assertThat(run.course().startedAt()).isEqualTo(T0);
    assertThat(run.course().ending()).isEqualTo(ArenaRun.Ending.FALLEN);
    assertThat(run.furthest()).isEqualTo(1);
    assertThat(run.fighters())
        .containsExactly(
            new ArenaRun.Fighter(
                new ArenaRun.Who(ALICE, "Alice", Optional.of("medic")),
                new ArenaRun.Combat(1, 3, Map.of("zombie", 1)),
                new ArenaRun.Earned(0, 0, 6, 3),
                ArenaRun.Progress.NONE),
            new ArenaRun.Fighter(
                new ArenaRun.Who(BOB, "Bob", Optional.of("ranger")),
                new ArenaRun.Combat(1, 1, Map.of("zombie", 1)),
                new ArenaRun.Earned(0, 0, 2, 1),
                ArenaRun.Progress.NONE));
  }

  @Test
  void bleedingOutIsADeathAndASpentSelfReviveIsNot() {
    var runner = runner("settlement");
    var alice = fixture.player(ALICE, "Alice");
    var bob = fixture.player(BOB, "Bob");
    arrive(runner, alice, "fighter");
    arrive(runner, bob, "fighter");
    start(runner);
    runner.hurt(bob, LETHAL, "zombie");
    fixture.clock.advance(Duration.ofSeconds(31));
    runner.tick();
    on(runner, new GameEvent.Leave(BOB));
    runner.hurt(alice, LETHAL, "zombie"); // alone now: her self-revive picks her up
    assertThat(fixture.finished).isEmpty();
    on(runner, new GameEvent.Disconnect(ALICE));

    assertThat(fixture.finished).hasSize(1);
    assertThat(fighter(BOB).combat().deaths()).isEqualTo(1);
    assertThat(fighter(ALICE).combat().deaths()).isZero();
    assertThat(fixture.finished.getFirst().course().ending()).isEqualTo(ArenaRun.Ending.LEFT);
  }

  @Test
  void aRunFallsWhenTheLastOneOutWasDeadEvenIfAnotherLeftBefore() {
    var runner = runner("settlement");
    arrive(runner, fixture.player(ALICE, "Alice"), "fighter");
    arrive(runner, fixture.player(BOB, "Bob"), "fighter");
    start(runner);
    on(runner, new GameEvent.Leave(BOB));
    on(runner, new GameEvent.Died(ALICE));

    var run = fixture.finished.getFirst();
    assertThat(run.course().ending()).isEqualTo(ArenaRun.Ending.FALLEN);
    assertThat(fighter(ALICE).combat().deathCauses()).isEqualTo(Map.of("unknown", 1));
  }

  @Test
  void aRunLeftByItsLastSurvivorIsLeftEvenAfterADeath() {
    var runner = runner("settlement");
    arrive(runner, fixture.player(ALICE, "Alice"), "fighter");
    arrive(runner, fixture.player(BOB, "Bob"), "fighter");
    start(runner);
    on(runner, new GameEvent.Died(BOB));
    on(runner, new GameEvent.Leave(ALICE));

    assertThat(fixture.finished.getFirst().course().ending()).isEqualTo(ArenaRun.Ending.LEFT);
  }

  @Test
  void aRunFallsWhenTheLastSurvivorLeavesATeammateWaitingForTheNextRound() {
    var runner = runner("settlement");
    var bob = fixture.player(BOB, "Bob");
    arrive(runner, fixture.player(ALICE, "Alice"), "fighter");
    arrive(runner, bob, "fighter");
    start(runner);
    runner.hurt(bob, LETHAL, "zombie");
    fixture.clock.advance(Duration.ofSeconds(31));
    runner.tick();
    on(runner, new GameEvent.Leave(ALICE));

    assertThat(fixture.finished).hasSize(1);
    assertThat(fixture.finished.getFirst().course().ending()).isEqualTo(ArenaRun.Ending.FALLEN);
    assertThat(fighter(BOB).combat().deaths()).isEqualTo(1);
    assertThat(fighter(ALICE).combat().deaths()).isZero();
  }

  @Test
  void everyRunHasItsOwnIdAndForgetsWhatTheLastOneBought() {
    var runner = runner("settlement");
    var alice = fixture.player(ALICE, "Alice");
    for (var run = 0; run < 2; run++) {
      arrive(runner, alice, "fighter");
      start(runner);
      if (run == 0) {
        runner.count().bought(ALICE, EmeraldUse.FOOD, Map.of("EMERALD", 2));
      }
      on(runner, new GameEvent.Leave(ALICE));
    }

    assertThat(fixture.finished).extracting(ArenaRun::id).doesNotHaveDuplicates().hasSize(2);
    assertThat(fixture.finished.getLast().fighters().getFirst().progress())
        .isEqualTo(ArenaRun.Progress.NONE);
  }

  @ParameterizedTest
  @ValueSource(strings = {"settlement", "rustworks"})
  void purchasesCountForTheirBuyerAndGiftsForNobody(String map) {
    var runner = runner(map);
    var alice = fixture.player(ALICE, "Alice");
    var bob = fixture.player(BOB, "Bob");
    arrive(runner, alice, "fighter");
    arrive(runner, bob, "fighter");
    start(runner);
    runner.items().give(alice, Material.EMERALD, 64);
    runner.items().give(alice, Material.GLOWSTONE_DUST, 4);
    var state = runner.map().state();
    var district =
        runner.map().content().zones().stream().filter(state::unlockable).findFirst().orElseThrow();
    var sign = district.purchaseSigns().getFirst();
    runner.actions().unlock(alice, district, sign); // asks first
    fixture.clock.advance(Duration.ofSeconds(1));
    runner.actions().unlock(alice, district, sign);
    new SurvivalEquipment(runner).enchant(alice);
    runner.actions().donate(alice, bob, Material.EMERALD, 5);
    var left = 64 - district.emeralds() - 4 - 5;
    assertThat(emeralds(alice)).isEqualTo(left);
    on(runner, new GameEvent.Leave(BOB));
    on(runner, new GameEvent.Leave(ALICE));

    assertThat(fixture.finished.getFirst().course().districtsOpened())
        .containsExactly(district.id());
    assertThat(fighter(BOB).progress()).isEqualTo(ArenaRun.Progress.NONE);
    assertThat(fighter(ALICE).progress().purchases())
        .isEqualTo(
            Map.of(
                EmeraldUse.DISTRICTS, new ArenaRun.Purchases(1, district.emeralds()),
                EmeraldUse.ENCHANTS, new ArenaRun.Purchases(1, 4)));
  }

  @Test
  void lateArrivalsWatchersAndBotsAreNotFighters() {
    var runner = runner("rustworks");
    var alice = fixture.player(ALICE, "Alice");
    var bot = fixture.bot(BOB, "Bot");
    fixture.player(CAROL, "Carol");
    arrive(runner, alice, "engineer");
    arrive(runner, bot, "engineer");
    start(runner);
    assertThat(runner.handle(new GameEvent.Join(CAROL, "Carol"))).contains(GameError.IN_PROGRESS);
    on(runner, new GameEvent.Spectate(CAROL, "Carol"));
    kill(runner, fixture.mobs.getFirst(), bot, alice);
    on(runner, new GameEvent.Leave(BOB));
    on(runner, new GameEvent.Leave(ALICE));

    assertThat(fixture.finished.getFirst().fighters())
        .extracting(fighter -> fighter.who().id())
        .containsExactly(ALICE);
    assertThat(fighter(ALICE).who().arenaClass()).contains("engineer");
    assertThat(fighter(ALICE).combat().kills()).isEqualTo(1);
  }

  @Test
  void stoppedAndPracticeRunsReportNothing() {
    var runner = runner("settlement");
    var alice = fixture.player(ALICE, "Alice");
    arrive(runner, alice, "fighter");
    start(runner);
    on(runner, new GameEvent.Stop());

    assertThat(runner.game().debugStart(3)).isTrue();
    arrive(runner, alice, "fighter");
    start(runner);
    on(runner, new GameEvent.Leave(ALICE));

    assertThat(fixture.finished).isEmpty();
  }
}
