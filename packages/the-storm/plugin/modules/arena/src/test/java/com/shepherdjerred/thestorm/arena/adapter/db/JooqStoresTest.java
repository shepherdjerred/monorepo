package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_SNAPSHOTS;
import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_SNAPSHOT_EFFECTS;
import static com.shepherdjerred.thestorm.arena.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.arena.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.arena.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.arena.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.RewardPayer;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Milestone;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Payment;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.app.store.RewardStore;
import com.shepherdjerred.thestorm.arena.domain.game.GameEffect.PayReward;
import com.shepherdjerred.thestorm.arena.testing.FakeWallets;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.snapshot.EffectRecord;
import com.shepherdjerred.thestorm.core.snapshot.Experience;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.Position;
import com.shepherdjerred.thestorm.core.snapshot.Snapshot;
import com.shepherdjerred.thestorm.core.snapshot.Vitals;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The repositories against a real, temporary SQLite database. */
final class JooqStoresTest {

  @TempDir Path directory;
  private StormDatabase database;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("arena", getClass().getClassLoader());
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void arenaCrystalRewardsAreOncePerMatchOrDailyMilestone() {
    var store = new JooqCrystalRewardStore(database);
    var wallets = new FakeWallets();
    var payer = new RewardPayer(wallets, store);
    var match = new UUID(3, 1);
    var day = LocalDate.of(2026, 9, 25);
    var daily = new Milestone(50, day, T0);

    var boss = new PayReward(ALICE, 15, 50);
    assertThat(payer.pay("colosseum", match, boss).join()).isPresent();
    assertThat(payer.pay("colosseum", match, boss).join()).isEmpty();
    assertThat(payer.pay("colosseum", new UUID(3, 2), boss).join()).isPresent();
    assertThat(payer.daily(ALICE, 10, daily).join()).isPresent();
    assertThat(payer.daily(ALICE, 10, daily).join()).isEmpty();
    assertThat(payer.daily(ALICE, 10, new Milestone(50, day.plusDays(1), T0)).join()).isPresent();
    assertThat(payer.daily(ALICE, 10, new Milestone(72, day, T0)).join()).isPresent();
    assertThat(wallets.receipts()).hasSize(5);
    assertThat(store.pending().join()).isEmpty();
    assertThat(new JooqRewardStore(database).pending(ALICE).join()).isEmpty();
  }

  @Test
  void startupRecoverySettlesQueuedRewardsWithoutRepeatingAlreadyCommittedTransfers() {
    var store = new JooqCrystalRewardStore(database);
    var wallets = new FakeWallets();
    var boss = new Payment(new UUID(3, 1), ALICE, 15, "arena:colosseum:wave40");
    var daily = new Payment(new UUID(3, 2), ALICE, 5, "arena:daily:wave20");
    assertThat(store.enqueue(boss, Optional.empty()).join()).contains(boss);
    assertThat(
            store
                .enqueue(daily, Optional.of(new Milestone(20, LocalDate.of(2026, 9, 25), T0)))
                .join())
        .contains(daily);
    assertThat(
            wallets
                .transferOnce(
                    new KeyedTransfer(
                        boss.id(),
                        new AccountId.Server(),
                        new AccountId.Player(ALICE),
                        Money.crystals(boss.crystals()),
                        boss.reason()))
                .join()
                .isOk())
        .isTrue();

    new RewardPayer(wallets, new JooqCrystalRewardStore(database)).recover().join();
    new RewardPayer(wallets, new JooqCrystalRewardStore(database)).recover().join();

    assertThat(wallets.receipts())
        .extracting(receipt -> receipt.reason())
        .containsExactly(boss.reason(), daily.reason());
    assertThat(store.pending().join()).isEmpty();
  }

  private static Snapshot snapshot(UUID player, String arena, List<EffectRecord> effects) {
    return new Snapshot(
        player,
        arena,
        new Position("world", 12.5, 64, -3.25, 90.5f, -10f),
        new Vitals(
            new Vitals.Condition(13.5, 17, 3.5f, 1.25f),
            "ADVENTURE",
            new Vitals.Flight(true, true, 0.35f),
            13),
        new Experience(30, 0.5f, 1395),
        ItemData.of(new byte[] {10, 20, 30, 40}),
        effects,
        T0,
        "");
  }

  @Test
  void survivalCreditsAreIdempotentAndPersistAcrossRuns() {
    var store = new JooqSurvivalProgress(database);
    var first =
        new com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress.Credit(
            ALICE, BOB, "round:1", 10);
    assertThat(store.xp(ALICE).join()).isZero();
    assertThat(store.credit(first).join()).isEqualTo(10);
    assertThat(store.credit(first).join()).isEqualTo(10);
    assertThat(
            store
                .credit(
                    new com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress.Credit(
                        ALICE, CAROL, "round:1", 10))
                .join())
        .isEqualTo(20);
    assertThat(store.xp(BOB).join()).isZero();
  }

  @Test
  void tutorialCompletionAndPreferencesPersistIndependentlyOfXp() {
    var store = new JooqSurvivalProgress(database);
    var entry =
        com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.of(
            com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.ENTRY);
    assertThat(store.tips(ALICE).join().seen()).isEmpty();
    assertThat(store.tips(ALICE).join().enabled()).isTrue();
    store.tip(ALICE, entry).join();
    store.tip(ALICE, entry).join();
    store.tipsEnabled(ALICE, false).join();
    assertThat(new JooqSurvivalProgress(database).tips(ALICE).join().seen()).containsExactly(entry);
    assertThat(store.tips(ALICE).join().enabled()).isFalse();
    assertThat(store.tips(BOB).join().seen()).isEmpty();
    store.resetTips(ALICE).join();
    assertThat(store.tips(ALICE).join().seen()).isEmpty();
    assertThat(store.tips(ALICE).join().enabled()).isFalse();
    assertThat(store.xp(ALICE).join()).isZero();
  }

  @Test
  void settlementBackupsRoundTripWithoutOverwritingTheirRecoveryPoint() {
    var store = new JooqSettlementStore(database);
    var backup =
        new com.shepherdjerred.thestorm.arena.app.store.SettlementStore.Backup(
            "abc",
            "world",
            List.of(
                new com.shepherdjerred.thestorm.arena.app.store.SettlementStore.Change(
                    new com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos(512, 72, 512),
                    "minecraft:dirt",
                    "minecraft:stone_bricks")),
            com.shepherdjerred.thestorm.arena.app.store.SettlementStore.Status.APPLYING);
    store.save(backup).join();
    assertThat(store.load("abc").join()).contains(backup);
    store
        .status("abc", com.shepherdjerred.thestorm.arena.app.store.SettlementStore.Status.APPLIED)
        .join();
    assertThat(store.load("abc").join().orElseThrow().status())
        .isEqualTo(com.shepherdjerred.thestorm.arena.app.store.SettlementStore.Status.APPLIED);
    assertThat(store.load("missing").join()).isEmpty();
  }

  @Test
  void snapshotsRoundTripExactly() {
    var store = new JooqSnapshotStore(database);
    var alice =
        snapshot(
            ALICE,
            "colosseum",
            List.of(
                new EffectRecord("minecraft:speed", 1, 600, false, true, true),
                new EffectRecord("minecraft:night_vision", 0, -1, true, false, false)));
    var bob = snapshot(BOB, "maze", List.of());

    store.save(alice).join();
    store.save(bob).join();

    assertThat(store.loadAll().join()).containsExactlyInAnyOrder(alice, bob);
  }

  @Test
  void onlyAConfirmedRestoreAllowsReplacement() {
    var store = new JooqSnapshotStore(database);
    store
        .save(
            snapshot(
                ALICE,
                "colosseum",
                List.of(new EffectRecord("minecraft:speed", 1, 60, false, true, true))))
        .join();
    var newer = snapshot(ALICE, "maze", List.of());
    var original = store.loadAll().join().getFirst();
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.save(newer).join())
        .hasCauseInstanceOf(org.jooq.exception.IntegrityConstraintViolationException.class);
    assertThat(store.loadAll().join()).containsExactly(original);
    assertThat(store.markRestored(ALICE, T0).join()).isTrue();
    store.save(newer).join();

    assertThat(store.loadAll().join()).containsExactly(newer);
  }

  @Test
  void deletingARestoredSnapshotRemovesItAndItsEffects() {
    var store = new JooqSnapshotStore(database);
    store
        .save(
            snapshot(
                ALICE,
                "colosseum",
                List.of(new EffectRecord("minecraft:speed", 1, 60, false, true, true))))
        .join();

    assertThat(store.markRestored(ALICE, T0).join()).isTrue();
    store.deleteRestored(ALICE).join();
    store.deleteRestored(BOB).join();

    var rows = database.read(dsl -> dsl.fetchCount(ARENA_SNAPSHOTS)).join();
    var orphans = database.read(dsl -> dsl.fetchCount(ARENA_SNAPSHOT_EFFECTS)).join();
    assertThat(rows).isZero();
    assertThat(orphans).isZero();
  }

  @Test
  void aSnapshotMarkedRestoredIsNeverLoadedAgainEvenIfItsDeleteNeverHappens() {
    var store = new JooqSnapshotStore(database);
    store.save(snapshot(ALICE, "colosseum", List.of())).join();
    store.save(snapshot(BOB, "colosseum", List.of())).join();

    assertThat(store.markRestored(ALICE, T0).join()).isTrue();
    assertThat(store.markRestored(ALICE, T0.plusSeconds(1)).join())
        .as("marked only once")
        .isFalse();

    assertThat(store.loadAll().join()).extracting(Snapshot::player).containsExactly(BOB);
    var marked =
        database
            .read(dsl ->
                dsl.select(ARENA_SNAPSHOTS.RESTORED_AT)
                    .from(ARENA_SNAPSHOTS)
                    .where(ARENA_SNAPSHOTS.PLAYER.eq(ALICE.toString()))
                    .fetchOptional(ARENA_SNAPSHOTS.RESTORED_AT))
            .join();
    assertThat(marked).contains(T0.toEpochMilli());
  }

  @Test
  void onlyRestoredSnapshotsAreDeletedAndANewSnapshotReplacesARestoredOne() {
    var store = new JooqSnapshotStore(database);
    store.save(snapshot(ALICE, "colosseum", List.of())).join();

    store.deleteRestored(ALICE).join();
    assertThat(store.loadAll().join()).as("unrestored is kept").hasSize(1);

    store.markRestored(ALICE, T0).join();
    var fresh = snapshot(ALICE, "maze", List.of());
    store.save(fresh).join();
    store.deleteRestored(ALICE).join();

    assertThat(store.loadAll().join()).containsExactly(fresh);
    assertThat(store.markRestored(CAROL, T0).join()).isFalse();
  }

  @Test
  void theLeaderboardKeepsEachPlayersBest() {
    var board = new JooqLeaderboardStore(database);
    board.record(new LeaderboardStore.Result(ALICE, "Alice", "colosseum", 30, T0)).join();
    board
        .record(new LeaderboardStore.Result(ALICE, "Alice2", "colosseum", 12, T0.plusSeconds(60)))
        .join();
    board
        .record(new LeaderboardStore.Result(BOB, "Bob", "colosseum", 45, T0.plusSeconds(5)))
        .join();
    board
        .record(new LeaderboardStore.Result(CAROL, "Carol", "colosseum", 30, T0.plusSeconds(10)))
        .join();
    board.record(new LeaderboardStore.Result(CAROL, "Carol", "maze", 72, T0)).join();

    assertThat(board.top("colosseum", 10).join())
        .containsExactly(
            new LeaderboardStore.Standing("Bob", 45),
            new LeaderboardStore.Standing("Alice2", 30),
            new LeaderboardStore.Standing("Carol", 30));
    assertThat(board.top("colosseum", 1).join()).hasSize(1);
    assertThat(board.best(ALICE, "colosseum").join()).isEqualTo(OptionalInt.of(30));
    assertThat(board.bestWave(CAROL, "maze").join()).isEqualTo(OptionalInt.of(72));
    assertThat(board.best(ALICE, "maze").join()).isEmpty();
  }

  @Test
  void aBetterResultReplacesTheOldOne() {
    var board = new JooqLeaderboardStore(database);
    board.record(new LeaderboardStore.Result(ALICE, "Alice", "colosseum", 10, T0)).join();

    board
        .record(new LeaderboardStore.Result(ALICE, "Alice", "colosseum", 11, T0.plusSeconds(1)))
        .join();

    assertThat(board.best(ALICE, "colosseum").join()).isEqualTo(OptionalInt.of(11));
  }

  @Test
  void aVaultOpensOncePerPlayerPerMilestonePerDay() {
    var rewards = new JooqRewardStore(database);
    var day = LocalDate.of(2026, 9, 25);
    var loot = ItemData.of(new byte[] {7, 7, 7});

    assertThat(rewards.claimVault(new RewardStore.VaultClaim(ALICE, 20, day, loot, T0)).join())
        .isEqualTo(RewardStore.Claim.OPENED);
    assertThat(rewards.claimVault(new RewardStore.VaultClaim(ALICE, 20, day, loot, T0)).join())
        .isEqualTo(RewardStore.Claim.ALREADY_OPENED);
    assertThat(rewards.claimVault(new RewardStore.VaultClaim(ALICE, 30, day, loot, T0)).join())
        .isEqualTo(RewardStore.Claim.OPENED);
    assertThat(
            rewards
                .claimVault(new RewardStore.VaultClaim(ALICE, 20, day.plusDays(1), loot, T0))
                .join())
        .isEqualTo(RewardStore.Claim.OPENED);
    assertThat(rewards.claimVault(new RewardStore.VaultClaim(BOB, 20, day, loot, T0)).join())
        .isEqualTo(RewardStore.Claim.OPENED);

    var waiting = rewards.pending(ALICE).join();
    assertThat(waiting).hasSize(3);
    assertThat(waiting)
        .extracting(RewardStore.PendingReward::reason)
        .containsExactly("vault:wave20", "vault:wave30", "vault:wave20");
    assertThat(waiting.getFirst().items()).isEqualTo(loot);
  }

  @Test
  void acknowledgingOnlyRetiresTheProvenPlayersLoot() {
    var rewards = new JooqRewardStore(database);
    var loot = ItemData.of(new byte[] {1});
    var day = LocalDate.of(2026, 9, 25);
    rewards.claimVault(new RewardStore.VaultClaim(ALICE, 10, day, loot, T0)).join();
    rewards.claimVault(new RewardStore.VaultClaim(BOB, 10, day, loot, T0)).join();

    var first = rewards.pending(ALICE).join();
    var second = rewards.pending(ALICE).join();

    assertThat(first).singleElement().satisfies(r -> assertThat(r.items()).isEqualTo(loot));
    assertThat(second).isEqualTo(first);
    rewards.acknowledge(ALICE, List.of(first.getFirst().id())).join();
    assertThat(rewards.pending(ALICE).join()).isEmpty();
    assertThat(rewards.pending(BOB).join()).hasSize(1);
  }

  @Test
  void unreadLootRemainsPendingUntilAcknowledged() {
    var rewards = new JooqRewardStore(database);
    var loot = ItemData.of(new byte[] {4, 2});
    rewards
        .claimVault(new RewardStore.VaultClaim(ALICE, 20, LocalDate.of(2026, 9, 25), loot, T0))
        .join();
    var claimed = rewards.pending(ALICE).join();

    assertThat(rewards.pending(ALICE).join())
        .singleElement()
        .satisfies(reward -> {
          assertThat(reward.reason()).isEqualTo("vault:wave20");
          assertThat(reward.items()).isEqualTo(loot);
        });
    assertThat(rewards.pending(ALICE).join()).isEqualTo(claimed);
  }
}
