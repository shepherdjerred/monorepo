package com.shepherdjerred.thestorm.skills.adapter.db;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skills.app.BlockMove;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqSkillLevelsTest {

  @TempDir Path directory;
  private StormDatabase database;
  private JooqSkillLevels levels;
  private JooqSkillPreferencesStore preferences;
  private JooqSkillLoadoutStore loadouts;
  private JooqMilestoneClaimStore milestones;
  private AtomicReference<Instant> clock;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("skills.db"));
    database.migrate("skills", getClass().getClassLoader());
    clock = new AtomicReference<>(Instant.parse("2026-01-01T00:00:00Z"));
    InstantSource time = clock::get;
    levels = new JooqSkillLevels(database);
    preferences = new JooqSkillPreferencesStore(database);
    loadouts = new JooqSkillLoadoutStore(database, time);
    milestones = new JooqMilestoneClaimStore(database, time);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  @Test
  void awardsArePersistentAndSerialized() throws Exception {
    var player = new UUID(0, 1);
    assertThat(await(levels.progress(player)).powerLevel()).isZero();
    var first = levels.award(player, "Alice", Skill.MINING, 60);
    var second = levels.award(player, "Alice", Skill.MINING, 60);
    await(first);
    await(second);
    var state = await(levels.progress(player));
    assertThat(state.experience()).containsEntry(Skill.MINING, 120L);
    assertThat(state.level(Skill.MINING)).isEqualTo(Experience.level(120L));
    assertThat(state.powerLevel()).isEqualTo(Experience.level(120L));
  }

  @Test
  void ranksTotalLevelsAndPerSkillAndUsesLatestName() throws Exception {
    var alice = new UUID(0, 1);
    var bob = new UUID(0, 2);
    int lv1 = (int) Experience.required(1);
    int lv5 = (int) Experience.required(5);
    await(levels.award(alice, "OldName", Skill.MINING, lv1));
    await(levels.award(alice, "Alice", Skill.FISHING, lv1));
    await(levels.award(bob, "Bob", Skill.MINING, lv5));
    await(levels.award(bob, "Bob", Skill.WOODCUTTING, lv1));

    var overall = await(levels.top(2));
    assertThat(overall).hasSize(2);
    assertThat(overall.getFirst().name()).isEqualTo("Bob");
    assertThat(overall.getFirst().powerLevel()).isEqualTo(6);
    assertThat(overall.get(1).name()).isEqualTo("Alice");
    assertThat(overall.get(1).powerLevel()).isEqualTo(2);

    var miningTop = await(levels.topBySkill(Skill.MINING, 2));
    assertThat(miningTop).hasSize(2);
    assertThat(miningTop.getFirst().name()).isEqualTo("Bob");
    assertThat(miningTop.getFirst().powerLevel()).isEqualTo(5);
    assertThat(miningTop.get(1).name()).isEqualTo("Alice");
    assertThat(miningTop.get(1).powerLevel()).isEqualTo(1);

    var fishingTop = await(levels.topBySkill(Skill.FISHING, 5));
    assertThat(fishingTop).hasSize(1);
    assertThat(fishingTop.getFirst().name()).isEqualTo("Alice");
  }

  @Test
  void progressForAllBatchesRequestedPlayersIncludingUntrained() throws Exception {
    var alice = new UUID(0, 10);
    var bob = new UUID(0, 11);
    var untrained = new UUID(0, 12);
    await(levels.award(alice, "Alice", Skill.ARCANA, 250));
    await(levels.award(bob, "Bob", Skill.COOKING, 500));

    assertThat(await(levels.progressForAll(List.of()))).isEmpty();
    var all = await(levels.progressForAll(List.of(alice, bob, untrained)));
    assertThat(all).containsOnlyKeys(alice, bob, untrained);
    assertThat(requireNonNull(all.get(alice)).experience()).containsEntry(Skill.ARCANA, 250L);
    assertThat(requireNonNull(all.get(bob)).experience()).containsEntry(Skill.COOKING, 500L);
    assertThat(requireNonNull(all.get(untrained)).powerLevel()).isZero();
  }

  @Test
  void preferencesLoadoutsAndMilestonesPersistAndResetCleanly() throws Exception {
    var player = new UUID(0, 20);
    var other = new UUID(0, 21);

    assertThat(await(preferences.get(player))).isEqualTo(SkillPreferences.defaults());
    var customPrefs =
        new SkillPreferences(
            SkillPreferences.DefaultView.CHAT,
            false,
            true,
            false,
            SkillPreferences.AbilityTrigger.SNEAK_RIGHT_CLICK,
            false,
            false,
            true);
    await(preferences.save(player, customPrefs));
    assertThat(await(preferences.get(player))).isEqualTo(customPrefs);

    assertThat(await(loadouts.get(player, Skill.MINING))).isEqualTo(SkillLoadout.empty());
    var miningLoadout = new SkillLoadout("super_breaker", "vein_finder", null);
    var arcanaLoadout = new SkillLoadout("arcane_surge", "mana_well", "spell_echo");
    await(loadouts.save(player, Skill.MINING, miningLoadout));
    await(loadouts.save(player, Skill.ARCANA, arcanaLoadout));
    assertThat(await(loadouts.get(player, Skill.MINING))).isEqualTo(miningLoadout);
    assertThat(await(loadouts.getAll(player)))
        .containsEntry(Skill.MINING, miningLoadout)
        .containsEntry(Skill.ARCANA, arcanaLoadout);

    var awardedAt = Instant.parse("2026-01-01T00:00:00Z");
    var claimedAt = Instant.parse("2026-01-01T01:00:00Z");
    assertThat(await(milestones.award(player, "mining:100"))).isTrue();
    assertThat(await(milestones.award(player, "mining:100"))).isFalse();
    clock.set(claimedAt);
    assertThat(await(milestones.markClaimed(player, "mining:100"))).isTrue();
    assertThat(await(milestones.markClaimed(player, "mining:100"))).isFalse();
    assertThat(await(milestones.markClaimed(player, "mining:250"))).isFalse();

    var claim = await(milestones.get(player, "mining:100")).orElseThrow();
    assertThat(claim.awardedAt()).isEqualTo(awardedAt);
    assertThat(claim.claimedAt()).isEqualTo(claimedAt);
    assertThat(claim.isClaimed()).isTrue();
    assertThat(await(milestones.list(player))).containsExactly(claim);

    await(levels.award(player, "Alice", Skill.MINING, 500));
    await(levels.award(other, "Bob", Skill.MINING, 500));
    await(levels.reset(player));

    assertThat(await(levels.progress(player)).powerLevel()).isZero();
    assertThat(await(preferences.get(player))).isEqualTo(SkillPreferences.defaults());
    assertThat(await(loadouts.getAll(player))).isEmpty();
    assertThat(await(milestones.list(player))).isEmpty();
    assertThat(await(levels.progress(other)).experience()).containsEntry(Skill.MINING, 500L);
  }

  @Test
  void capIsStoredWithoutOverflow() throws Exception {
    var player = new UUID(0, 3);
    long cap = Experience.required(Experience.MAX_LEVEL);
    int rounds = (int) (cap / Integer.MAX_VALUE) + 1;
    for (int i = 0; i < rounds; i++) {
      await(levels.award(player, "Max", Skill.REPAIR, Integer.MAX_VALUE));
    }
    assertThat(await(levels.progress(player)).experience()).containsEntry(Skill.REPAIR, cap);
  }

  @Test
  void placedBlocksRemainIneligibleAcrossStoreInstances() throws Exception {
    var placed = new BlockPosition(new UUID(2, 1), 17, 80, -30);
    var natural = new BlockPosition(new UUID(2, 1), 18, 80, -30);
    assertThat(await(levels.markPlaced(placed))).isTrue();
    database.close();
    database = StormDatabase.open(directory.resolve("skills.db"));
    database.migrate("skills", getClass().getClassLoader());
    var afterRestart = new JooqSkillLevels(database);
    assertThat(await(afterRestart.wasPlacedAndForget(placed))).isTrue();
    assertThat(await(afterRestart.wasPlacedAndForget(placed))).isFalse();
    assertThat(await(afterRestart.wasPlacedAndForget(natural))).isFalse();
  }

  @Test
  void pistonChainMovesOnlyPlacedMarkersAtomically() throws Exception {
    var world = new UUID(2, 2);
    var first = new BlockPosition(world, 10, 64, 10);
    var second = new BlockPosition(world, 11, 64, 10);
    var third = new BlockPosition(world, 12, 64, 10);
    assertThat(await(levels.markPlaced(first))).isTrue();
    await(levels.movePlaced(List.of(new BlockMove(first, second), new BlockMove(second, third))));
    assertThat(await(levels.wasPlacedAndForget(first))).isFalse();
    assertThat(await(levels.wasPlacedAndForget(second))).isTrue();
    assertThat(await(levels.wasPlacedAndForget(third))).isFalse();

    assertThat(await(levels.markPlaced(first))).isTrue();
    assertThat(await(levels.markPlaced(second))).isTrue();
    await(levels.movePlaced(List.of(new BlockMove(first, second), new BlockMove(second, third))));
    assertThat(await(levels.wasPlacedAndForget(first))).isFalse();
    assertThat(await(levels.wasPlacedAndForget(second))).isTrue();
    assertThat(await(levels.wasPlacedAndForget(third))).isTrue();
  }

  @Test
  void clearPlacedRemovesRequestedMarkersWithoutTouchingOtherCoordinates() throws Exception {
    var world = new UUID(2, 3);
    var trunk = new BlockPosition(world, 10, 64, 10);
    var branch = new BlockPosition(world, 11, 66, 10);
    var untouched = new BlockPosition(world, 20, 64, 20);
    var absent = new BlockPosition(world, 30, 64, 30);

    assertThat(await(levels.clearPlaced(List.of()))).isZero();
    assertThat(await(levels.markPlaced(trunk))).isTrue();
    assertThat(await(levels.markPlaced(branch))).isTrue();
    assertThat(await(levels.markPlaced(untouched))).isTrue();

    assertThat(await(levels.clearPlaced(List.of(trunk, branch, absent, trunk)))).isEqualTo(2);
    assertThat(await(levels.wasPlacedAndForget(trunk))).isFalse();
    assertThat(await(levels.wasPlacedAndForget(branch))).isFalse();
    assertThat(await(levels.wasPlacedAndForget(untouched))).isTrue();
  }

  @Test
  void wasPlacedAndForgetAllReturnsAndClearsOnlyPlacedSubset() throws Exception {
    var world = new UUID(2, 5);
    var base = new BlockPosition(world, 5, 64, 5);
    var middle = new BlockPosition(world, 5, 65, 5);
    var top = new BlockPosition(world, 5, 66, 5);

    assertThat(await(levels.wasPlacedAndForgetAll(List.of()))).isEmpty();
    assertThat(await(levels.markPlaced(base))).isTrue();
    assertThat(await(levels.markPlaced(top))).isTrue();

    assertThat(await(levels.wasPlacedAndForgetAll(List.of(base, middle, top, base))))
        .containsExactlyInAnyOrder(base, top);
    assertThat(await(levels.wasPlacedAndForget(base))).isFalse();
    assertThat(await(levels.wasPlacedAndForget(middle))).isFalse();
    assertThat(await(levels.wasPlacedAndForget(top))).isFalse();
  }

  @Test
  void fallingBlockDetachesSourceBeforeLanding() throws Exception {
    var world = new UUID(2, 4);
    var source = new BlockPosition(world, 4, 80, 4);
    var destination = new BlockPosition(world, 4, 70, 4);
    var entity = new UUID(3, 4);
    assertThat(await(levels.markPlaced(source))).isTrue();
    assertThat(await(levels.launchFalling(source, entity))).isTrue();
    assertThat(await(levels.markPlaced(source))).isTrue();
    assertThat(await(levels.landFalling(entity, destination))).isTrue();
    assertThat(await(levels.wasPlacedAndForget(source))).isTrue();
    assertThat(await(levels.wasPlacedAndForget(destination))).isTrue();
    assertThat(await(levels.landFalling(entity, destination))).isFalse();
  }
}
