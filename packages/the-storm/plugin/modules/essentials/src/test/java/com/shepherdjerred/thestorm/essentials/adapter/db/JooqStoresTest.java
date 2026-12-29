package com.shepherdjerred.thestorm.essentials.adapter.db;

import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_BACK_HISTORY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.essentials.adapter.files.HistoricalHomeCatalog;
import com.shepherdjerred.thestorm.essentials.app.TeleportAttempt;
import com.shepherdjerred.thestorm.essentials.app.store.KitClaimStore.KitClaim;
import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore.KnownPlayer;
import com.shepherdjerred.thestorm.essentials.app.store.TeleportUsageStore.Confirmation;
import com.shepherdjerred.thestorm.essentials.domain.back.BackEntry;
import com.shepherdjerred.thestorm.essentials.domain.home.HistoricalHome;
import com.shepherdjerred.thestorm.essentials.domain.home.Home;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeError;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeRules;
import com.shepherdjerred.thestorm.essentials.domain.kit.Kit;
import com.shepherdjerred.thestorm.essentials.domain.kit.KitError;
import com.shepherdjerred.thestorm.essentials.domain.kit.KitItem;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Actor;
import com.shepherdjerred.thestorm.essentials.domain.moderation.AuditEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.ModerationAction;
import com.shepherdjerred.thestorm.essentials.domain.moderation.PendingWarning;
import com.shepherdjerred.thestorm.essentials.domain.place.PlaceName;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.domain.place.Warp;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqStoresTest {

  static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  static final Instant T0 = Instant.parse("2026-09-25T12:00:00Z");
  static final LocalDate DAY = LocalDate.of(2026, 9, 25);

  @TempDir Path directory;
  StormDatabase database;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("essentials", JooqStoresTest.class.getClassLoader());
  }

  private void confirm(JooqTeleportUsageStore store, Confirmation confirmation) {
    store.confirm(confirmation).join();
  }

  @AfterEach
  void close() {
    database.close();
  }

  static Position at(double x) {
    return new Position("world", x, 64.5, -12.25, 90.5f, -30f);
  }

  static Home home(String name, double x) {
    return new Home(new PlaceName(name), at(x));
  }

  static Position archived(double x) {
    return new Position("world", x, 64.5, -12.25, 0, 0);
  }

  @Test
  void aFailedArchiveImportUnblocksNormalHomeReadsWritesAndDeletes() {
    new JooqHomeStore(database).set(ALICE, home("base", 9), 3).join();
    var importAttempt = new java.util.concurrent.CompletableFuture<Void>();
    var store = new JooqHomeStore(database, importAttempt);
    var reading = store.homes(ALICE);
    var writing = store.set(BOB, home("new", 12), 3);
    assertThat(reading).isNotDone();
    assertThat(writing).isNotDone();
    importAttempt.completeExceptionally(new IllegalStateException("unreadable player respawn"));
    assertThat(reading.join()).containsExactly(home("base", 9));
    assertThat(writing.join().isOk()).isTrue();
    assertThat(store.homes(BOB).join()).containsExactly(home("new", 12));
    assertThat(store.delete(ALICE, new PlaceName("base")).join()).isTrue();
  }

  @Test
  void aHomeIsPrivateUntilItsOwnerSharesIt() {
    var store = new JooqHomeStore(database);
    store.set(ALICE, home("base", 9), 3).join();
    store.set(ALICE, home("farm", 10), 3).join();
    assertThat(store.sharedHomes(ALICE).join()).isEmpty();

    assertThat(store.share(ALICE, new PlaceName("farm"), true).join()).isTrue();
    assertThat(store.sharedHomes(ALICE).join()).containsExactly(home("farm", 10));
    assertThat(store.sharedHomes(BOB).join()).isEmpty();
    assertThat(store.homes(ALICE).join()).containsExactly(home("base", 9), home("farm", 10));

    assertThat(store.share(ALICE, new PlaceName("farm"), false).join()).isTrue();
    assertThat(store.sharedHomes(ALICE).join()).isEmpty();
  }

  @Test
  void sharingAHomeThatDoesNotExistChangesNothing() {
    var store = new JooqHomeStore(database);
    store.set(BOB, home("base", 9), 3).join();
    assertThat(store.share(ALICE, new PlaceName("base"), true).join()).isFalse();
    assertThat(store.sharedHomes(BOB).join()).isEmpty();
  }

  @Test
  void movingOrRenamingASharedHomeKeepsItSharedAndDeletingForgetsIt() {
    var store = new JooqHomeStore(database);
    store.set(ALICE, home("base", 9), 3).join();
    store.share(ALICE, new PlaceName("base"), true).join();

    store.set(ALICE, home("base", 20), 3).join();
    assertThat(store.sharedHomes(ALICE).join()).containsExactly(home("base", 20));

    assertThat(store.rename(ALICE, new PlaceName("base"), new PlaceName("castle")).join()).isTrue();
    assertThat(store.sharedHomes(ALICE).join()).containsExactly(home("castle", 20));

    assertThat(store.delete(ALICE, new PlaceName("castle")).join()).isTrue();
    store.set(ALICE, home("castle", 30), 3).join();
    assertThat(store.sharedHomes(ALICE).join()).isEmpty();
  }

  @Test
  void migratingTwiceIsHarmless() {
    database.migrate("essentials", JooqStoresTest.class.getClassLoader());
  }

  @Test
  void restoredHomesUseOrdinaryCommandsAndReceiptsSurviveDeletion() {
    var importer = new JooqHomeImport(database);
    var store = new JooqHomeStore(database);
    var old = new HistoricalHome(ALICE, "2015", new Position("world", 1.5, 70, 2.5, 0, 0));
    var newer = new HistoricalHome(ALICE, "2016", new Position("map2", 5.5, 70, 6.5, 0, 0));
    store.set(ALICE, home("base", 9), 3).join();
    assertThat(importer.importHomes(List.of(old, newer)).join()).isEqualTo(2);
    assertThat(store.homes(ALICE).join())
        .containsExactly(
            home("base", 9),
            new Home(new PlaceName("home"), newer.position()),
            new Home(new PlaceName("map1"), old.position()));
    store.rename(ALICE, new PlaceName("home"), new PlaceName("castle")).join();
    store.delete(ALICE, new PlaceName("map1")).join();
    assertThat(new JooqHomeImport(database).importHomes(List.of(old, newer)).join()).isZero();
    assertThat(store.homes(ALICE).join())
        .containsExactly(home("base", 9), new Home(new PlaceName("castle"), newer.position()));
    var changed = new HistoricalHome(ALICE, "2015", archived(100));
    var bob = new HistoricalHome(BOB, "2016", archived(200));
    assertThatThrownBy(() -> importer.importHomes(List.of(bob, changed)).join())
        .hasRootCauseInstanceOf(IllegalStateException.class);
    assertThat(store.homes(BOB).join()).isEmpty();
  }

  @Test
  void restoredHomesPreserveExistingNamesBedsAndDeduplicateDestinations() {
    var importer = new JooqHomeImport(database);
    var store = new JooqHomeStore(database);
    store.set(ALICE, home("home", 9), 3).join();
    store.set(ALICE, home("map2", 10), 3).join();
    store.insertBedIfAbsent(ALICE, at(20)).join();
    var old = new HistoricalHome(ALICE, "2015", archived(20));
    var newer = new HistoricalHome(ALICE, "2016", archived(30));
    var town = new HistoricalHome(ALICE, "town", archived(30));
    assertThat(importer.importHomes(List.of(old, newer, town)).join()).isEqualTo(3);
    assertThat(store.homes(ALICE).join())
        .hasSize(4)
        .contains(
            home("bed", 20),
            home("home", 9),
            home("map2", 10),
            new Home(new PlaceName("map2-2"), archived(30)));
  }

  @Test
  void bedImportPreservesNativeRespawnsAndNeverRecreatesDeletedBeds() {
    var importer = new JooqHomeImport(database);
    var store = new JooqHomeStore(database);
    var old = new HistoricalHome(ALICE, "2015", archived(20));
    var newer = new HistoricalHome(ALICE, "2016", archived(30));
    var nativeBed = new HistoricalHome(BOB, "2015", archived(40));
    var sources = List.of(old, newer, nativeBed);
    assertThat(importer.importBeds(sources, java.util.Set.of(BOB)).join()).isEqualTo(1);
    assertThat(store.homes(ALICE).join()).containsExactly(new Home(HomeRules.BED, archived(30)));
    assertThat(store.homes(BOB).join()).isEmpty();
    store.delete(ALICE, HomeRules.BED).join();
    assertThat(importer.importBeds(sources, java.util.Set.of()).join()).isZero();
    assertThat(store.homes(ALICE).join()).isEmpty();
    assertThat(store.homes(BOB).join()).isEmpty();
  }

  @Test
  void publishedHomeCatalogImportsOnce() {
    var importer = new JooqHomeImport(database);
    var catalog = HistoricalHomeCatalog.load();
    assertThat(importer.importHomes(catalog).join()).isEqualTo(530);
    assertThat(importer.importHomes(catalog).join()).isZero();
    var example = catalog.getFirst();
    assertThat(new JooqHomeStore(database).homes(example.player()).join())
        .anyMatch(home -> home.position().equals(example.position()));
  }

  @Test
  void teleportChargeObligationsSurviveStoreRecreationUntilDeleted() {
    var id = UUID.fromString("00000000-0000-0000-0000-000000000042");
    var attempt = new TeleportAttempt(id, ALICE, TeleportKind.HOME, 25);
    var first = new JooqTeleportAttemptStore(database);

    first.insert(attempt).join();

    var reopened = new JooqTeleportAttemptStore(database);
    assertThat(reopened.pending().join()).containsExactly(attempt);
    reopened.delete(id).join();
    assertThat(first.pending().join()).isEmpty();
  }

  @Test
  void homesAreSetMovedListedAndDeletedPerPlayer() {
    var homes = new JooqHomeStore(database);

    assertThat(homes.set(ALICE, home("base", 1), 2).join())
        .isEqualTo(Result.ok(HomeRules.Change.CREATED));
    assertThat(homes.set(ALICE, home("farm", 2), 2).join())
        .isEqualTo(Result.ok(HomeRules.Change.CREATED));
    assertThat(homes.set(ALICE, home("mine", 3), 2).join())
        .isEqualTo(Result.err(new HomeError.LimitReached(2)));
    assertThat(homes.set(ALICE, home("base", 9), 2).join())
        .isEqualTo(Result.ok(HomeRules.Change.MOVED));
    assertThat(homes.set(BOB, home("base", 5), 1).join())
        .isEqualTo(Result.ok(HomeRules.Change.CREATED));

    assertThat(homes.homes(ALICE).join()).containsExactly(home("base", 9), home("farm", 2));
    assertThat(homes.delete(ALICE, new PlaceName("farm")).join()).isTrue();
    assertThat(homes.delete(ALICE, new PlaceName("farm")).join()).isFalse();
    assertThat(homes.homes(ALICE).join()).containsExactly(home("base", 9));
    assertThat(homes.homes(BOB).join()).containsExactly(home("base", 5));
  }

  @Test
  void anExistingBedIsNotReplacedByABackfill() {
    var homes = new JooqHomeStore(database);
    var imported = new Position("world", 10.5, 64, -3.5, 180, 0);

    assertThat(homes.bedOwners().join()).isEmpty();
    assertThat(homes.insertBedIfAbsent(ALICE, imported).join()).isTrue();
    assertThat(homes.insertBedIfAbsent(ALICE, at(4)).join()).isFalse();
    assertThat(homes.set(ALICE, home("farm", 2), 1).join())
        .isEqualTo(Result.ok(HomeRules.Change.CREATED));

    assertThat(homes.bedOwners().join()).containsExactly(ALICE);
    assertThat(homes.homes(ALICE).join())
        .containsExactly(new Home(HomeRules.BED, imported), home("farm", 2));
  }

  @Test
  void cancellingAnImportedBedPreservesANewerBed() {
    var homes = new JooqHomeStore(database);
    var imported = at(10);
    var newer = at(20);
    assertThat(homes.insertBedIfAbsent(ALICE, imported).join()).isTrue();
    homes.set(ALICE, new Home(HomeRules.BED, newer), 1).join();
    assertThat(homes.deleteBedIfMatches(ALICE, imported).join()).isFalse();
    assertThat(homes.homes(ALICE).join()).containsExactly(new Home(HomeRules.BED, newer));
    assertThat(homes.deleteBedIfMatches(ALICE, newer).join()).isTrue();
  }

  @Test
  void warpsAreSavedMovedAndDeleted() {
    var warps = new JooqWarpStore(database);
    var arena = new Warp(new PlaceName("arena"), at(1));

    warps.save(arena).join();
    warps.save(new Warp(new PlaceName("arena"), at(2))).join();
    warps.save(new Warp(new PlaceName("mine"), at(3))).join();

    assertThat(warps.all().join())
        .containsExactly(
            new Warp(new PlaceName("arena"), at(2)), new Warp(new PlaceName("mine"), at(3)));
    assertThat(warps.delete(new PlaceName("arena")).join()).isTrue();
    assertThat(warps.delete(new PlaceName("arena")).join()).isFalse();
  }

  @Test
  void backHistoryKeepsTheNewestEntriesPerPlayer() {
    var back = new JooqBackStore(database);
    for (var i = 1; i <= 4; i++) {
      back.push(ALICE, new BackEntry(at(i), BackEntry.Cause.TELEPORT, T0.plusSeconds(i)), 3).join();
    }
    back.push(ALICE, new BackEntry(at(5), BackEntry.Cause.DEATH, T0.plusSeconds(5)), 3).join();
    back.push(BOB, new BackEntry(at(9), BackEntry.Cause.DEATH, T0), 3).join();

    var history = back.history(ALICE, 3).join();

    assertThat(history.entries())
        .containsExactly(
            new BackEntry(at(5), BackEntry.Cause.DEATH, T0.plusSeconds(5)),
            new BackEntry(at(4), BackEntry.Cause.TELEPORT, T0.plusSeconds(4)),
            new BackEntry(at(3), BackEntry.Cause.TELEPORT, T0.plusSeconds(3)));
    var rows = database.read(dsl -> dsl.fetchCount(ESSENTIALS_BACK_HISTORY)).join();
    assertThat(rows).isEqualTo(4);
    assertThat(back.history(BOB, 3).join().entries()).hasSize(1);
  }

  @Test
  void kitClaimsEnforceCooldownsAtomically() {
    var claims = new JooqKitClaimStore(database);
    var bread = new KitItem("BREAD", 1, Optional.empty(), Map.of());
    var daily = new Kit(List.of(bread), List.of(), Duration.ofDays(1), false);
    var starter = new Kit(List.of(bread), List.of(), Duration.ZERO, true);

    assertThat(claims.claim(ALICE, new KitClaim("daily", daily, T0)).join())
        .isEqualTo(Result.ok(T0));
    assertThat(claims.claim(ALICE, new KitClaim("daily", daily, T0.plusSeconds(60))).join())
        .isEqualTo(Result.err(new KitError.OnCooldown(Duration.ofDays(1).minusSeconds(60))));
    var tomorrow = T0.plus(Duration.ofDays(1));
    assertThat(claims.claim(ALICE, new KitClaim("daily", daily, tomorrow)).join())
        .isEqualTo(Result.ok(tomorrow));
    assertThat(claims.claim(ALICE, new KitClaim("daily", daily, tomorrow.plusSeconds(1))).join())
        .isEqualTo(Result.err(new KitError.OnCooldown(Duration.ofDays(1).minusSeconds(1))));

    assertThat(claims.claim(ALICE, new KitClaim("starter", starter, T0)).join())
        .isEqualTo(Result.ok(T0));
    assertThat(claims.claim(ALICE, new KitClaim("starter", starter, tomorrow)).join())
        .isEqualTo(Result.err(new KitError.AlreadyClaimed()));
    assertThat(claims.claim(BOB, new KitClaim("starter", starter, tomorrow)).join())
        .isEqualTo(Result.ok(tomorrow));
  }

  @Test
  void zeroCooldownClaimsInTheSameMillisecondHaveDistinctDeliveryMarkers() {
    var claims = new JooqKitClaimStore(database);
    var bread = new KitItem("BREAD", 1, Optional.empty(), Map.of());
    var reusable = new Kit(List.of(bread), List.of(), Duration.ZERO, false);

    assertThat(claims.claim(ALICE, new KitClaim("bread", reusable, T0)).join())
        .isEqualTo(Result.ok(T0));
    assertThat(claims.claim(ALICE, new KitClaim("bread", reusable, T0)).join())
        .isEqualTo(Result.ok(T0));
    assertThat(claims.pending(ALICE).join())
        .extracting(pending -> pending.claimedAt().toEpochMilli())
        .containsExactly(T0.toEpochMilli(), T0.toEpochMilli() + 1);
  }

  @Test
  void firstJoinRecordsStarterClaimAndDeliveryInTheSameTransaction() {
    var players = new JooqPlayerStore(database);
    var kits = new JooqKitClaimStore(database);

    assertThat(
            players.recordJoin(new KnownPlayer(ALICE, "Alice", T0), Optional.of("starter")).join())
        .isTrue();
    assertThat(kits.pending(ALICE).join())
        .containsExactly(
            new com.shepherdjerred.thestorm.essentials.app.store.KitClaimStore.PendingKit(
                "starter", T0));
    assertThat(
            players
                .recordJoin(
                    new KnownPlayer(ALICE, "Alice", T0.plusSeconds(1)), Optional.of("starter"))
                .join())
        .isFalse();
    assertThat(kits.pending(ALICE).join()).hasSize(1);
    assertThat(players.recordJoin(new KnownPlayer(BOB, "Bob", T0), Optional.empty()).join())
        .isTrue();
    assertThat(kits.pending(BOB).join()).isEmpty();
  }

  @Test
  void teleportCooldownsArePerKindAndConfirmedExactlyOnce() {
    var store = new JooqTeleportUsageStore(database);
    var op = UUID.randomUUID();
    var attempts = new JooqTeleportAttemptStore(database);
    attempts.insert(new TeleportAttempt(op, ALICE, TeleportKind.WARP, 15)).join();

    var noPaid = Optional.<Instant>empty();
    var noDay = Optional.<LocalDate>empty();
    assertThat(store.find(ALICE, 5, DAY).join()).isEmpty();
    var homeConfirm =
        new Confirmation(
            ALICE, UUID.randomUUID(), TeleportKind.HOME, T0.plusSeconds(60), noPaid, noDay);
    confirm(store, homeConfirm);
    assertThat(store.find(ALICE, 5, DAY).join().orElseThrow().until(TeleportKind.HOME))
        .isEqualTo(T0.plusSeconds(60));
    var t60 = Optional.of(T0.plusSeconds(60));
    var first =
        new Confirmation(ALICE, op, TeleportKind.WARP, T0.plusSeconds(30), Optional.of(T0), noDay);
    var dup = new Confirmation(ALICE, op, TeleportKind.WARP, T0.plusSeconds(90), t60, noDay);
    confirm(store, first);
    confirm(store, dup);
    var usage = store.find(ALICE, 5, DAY).join().orElseThrow();
    assertThat(usage.until(TeleportKind.HOME)).isEqualTo(T0.plusSeconds(60));
    assertThat(usage.until(TeleportKind.WARP)).isEqualTo(T0.plusSeconds(30));
    assertThat(usage.paidArrivals()).containsExactly(T0);
    assertThat(attempts.pending().join()).isEmpty();
    assertThat(store.find(BOB, 5, DAY).join()).isEmpty();

    database.close();
    database = StormDatabase.open(directory.resolve("t.db"));
    var reopened = new JooqTeleportUsageStore(database).find(ALICE, 5, DAY).join().orElseThrow();
    assertThat(reopened.until(TeleportKind.HOME)).isEqualTo(T0.plusSeconds(60));
    assertThat(reopened.until(TeleportKind.WARP)).isEqualTo(T0.plusSeconds(30));
    assertThat(reopened.paidArrivals()).containsExactly(T0);
  }

  @Test
  void lateConfirmationCannotShortenAnotherTripCooldownOrChangeItsPayer() {
    var store = new JooqTeleportUsageStore(database);
    var op = UUID.randomUUID();
    var empty = Optional.<Instant>empty();
    var noDay = Optional.<LocalDate>empty();
    var initial = new Confirmation(ALICE, op, TeleportKind.HOME, T0.plusSeconds(120), empty, noDay);
    confirm(store, initial);
    var warp =
        new Confirmation(
            ALICE, UUID.randomUUID(), TeleportKind.WARP, T0.plusSeconds(31), empty, noDay);
    var shorter =
        new Confirmation(
            ALICE, UUID.randomUUID(), TeleportKind.HOME, T0.plusSeconds(30), empty, noDay);
    confirm(store, warp);
    confirm(store, shorter);
    assertThat(store.find(ALICE, 5, DAY).join().orElseThrow().until(TeleportKind.HOME))
        .isEqualTo(T0.plusSeconds(120));
    assertThat(store.find(ALICE, 5, DAY).join().orElseThrow().until(TeleportKind.WARP))
        .isEqualTo(T0.plusSeconds(31));
    var wrong = new Confirmation(BOB, op, TeleportKind.HOME, T0.plusSeconds(120), empty, noDay);
    assertThatThrownBy(() -> confirm(store, wrong))
        .hasRootCauseInstanceOf(IllegalStateException.class);
    assertThat(store.find(BOB, 5, DAY).join()).isEmpty();
  }

  @Test
  void theModerationLogIsAppendOnlyAndOrdered() {
    var log = new JooqModerationLogStore(database);
    var staff = Actor.player(BOB, "RiotShielder");
    var kick =
        AuditEntry.of(ALICE, ModerationAction.KICK, staff, AuditEntry.Term.permanent("spam", T0));
    var tempban =
        AuditEntry.of(
            ALICE,
            ModerationAction.BAN,
            Actor.CONSOLE,
            new AuditEntry.Term(Optional.of(Duration.ofDays(3)), "griefing", T0.plusSeconds(1)));
    var other =
        AuditEntry.of(
            BOB, ModerationAction.KICK, Actor.CONSOLE, AuditEntry.Term.permanent("afk", T0));

    log.append(kick).join();
    log.append(tempban).join();
    log.append(other).join();

    assertThat(log.all().join()).containsExactly(kick, tempban, other);
    assertThat(log.history(ALICE, 10).join())
        .containsExactly(
            new LoggedEntry(tempban, Optional.empty()), new LoggedEntry(kick, Optional.empty()));
    assertThat(log.history(ALICE, 1).join())
        .containsExactly(new LoggedEntry(tempban, Optional.empty()));
  }

  @Test
  void aWarningWaitsUntilClaimedOnceAndCanBeReturned() {
    var log = new JooqModerationLogStore(database);
    var staff = Actor.player(BOB, "RiotShielder");
    var kick =
        AuditEntry.of(ALICE, ModerationAction.KICK, staff, AuditEntry.Term.permanent("spam", T0));
    var first =
        AuditEntry.of(ALICE, ModerationAction.WARN, staff, AuditEntry.Term.permanent("caps", T0));
    var second =
        AuditEntry.of(
            ALICE,
            ModerationAction.WARN,
            Actor.CONSOLE,
            AuditEntry.Term.permanent("spawn camping", T0.plusSeconds(1)));
    log.append(kick).join();
    log.append(first).join();
    log.append(second).join();

    assertThat(log.history(ALICE, 10).join())
        .extracting(LoggedEntry::deliveredAt)
        .containsOnly(Optional.empty());
    assertThat(log.sanctions(ALICE, 10).join()).containsExactly(kick);
    assertThat(log.claimWarnings(BOB, T0).join()).isEmpty();

    var delivered = T0.plusSeconds(60);
    var claimed = log.claimWarnings(ALICE, delivered).join();
    assertThat(claimed)
        .extracting(PendingWarning::reason, PendingWarning::actor)
        .containsExactly(tuple("caps", staff), tuple("spawn camping", Actor.CONSOLE));
    assertThat(log.claimWarnings(ALICE, delivered).join()).isEmpty();
    assertThat(log.history(ALICE, 10).join())
        .containsExactly(
            new LoggedEntry(second, Optional.of(delivered)),
            new LoggedEntry(first, Optional.of(delivered)),
            new LoggedEntry(kick, Optional.empty()));

    log.releaseWarnings(claimed.subList(1, 2)).join();
    assertThat(log.claimWarnings(ALICE, delivered.plusSeconds(5)).join())
        .extracting(PendingWarning::reason)
        .containsExactly("spawn camping");
  }

  @Test
  void resettingAWarnedPlayerRemovesTheirWaitingWarnings() {
    var log = new JooqModerationLogStore(database);
    log.append(
            AuditEntry.of(
                ALICE, ModerationAction.WARN, Actor.CONSOLE, AuditEntry.Term.permanent("caps", T0)))
        .join();

    new JooqPlayerReset(database).reset(ALICE, T0.plusSeconds(1)).join();

    assertThat(log.history(ALICE, 10).join()).isEmpty();
    assertThat(log.claimWarnings(ALICE, T0.plusSeconds(2)).join()).isEmpty();
  }

  @Test
  void playersAreNewOnlyOnTheirFirstJoinAndKeepTheirLatestName() {
    var players = new JooqPlayerStore(database);

    assertThat(players.recordJoin(new KnownPlayer(ALICE, "Alice", T0), Optional.empty()).join())
        .isTrue();
    assertThat(
            players
                .recordJoin(new KnownPlayer(ALICE, "Alyce", T0.plusSeconds(60)), Optional.empty())
                .join())
        .isFalse();
    assertThat(players.recordJoin(new KnownPlayer(BOB, "Bob", T0), Optional.empty()).join())
        .isTrue();

    assertThat(players.all().join())
        .containsExactlyInAnyOrder(
            new KnownPlayer(ALICE, "Alyce", T0.plusSeconds(60)), new KnownPlayer(BOB, "Bob", T0));
  }
}
