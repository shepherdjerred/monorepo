package com.shepherdjerred.thestorm.snd.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.adapter.db.JooqLedgerStore;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.domain.TransferRules;
import com.shepherdjerred.thestorm.snd.app.PayoutService;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class SndCurrencyUpgradeTest {
  @TempDir Path directory;

  @Test
  void upgradesBalancesReceiptsAndPendingOutboxesWithoutPayingTwice() throws Exception {
    var root = directory.resolve("previous");
    copy(
        root,
        "economy",
        List.of(
            "V1__ledger.sql",
            "V2__player_names.sql",
            "V3__idempotent_transfers.sql",
            "V4__currencies.sql"));
    copy(
        root,
        "rwf",
        List.of(
            "V1__rwf.sql",
            "V2__credits_currency.sql",
            "V2_1__legacy_crystal_earnings.sql",
            "V3__match_stats.sql",
            "V4__kit_shop.sql",
            "V5__snapshot_flight_and_immunity.sql",
            "V6__killstreak_preferences.sql",
            "V7__rename_map_quarantine.sql"));
    var festivalRoot = directory.resolve("festival");
    copy(
        festivalRoot,
        "economy",
        List.of(
            "V1__ledger.sql",
            "V2__player_names.sql",
            "V3__idempotent_transfers.sql",
            "V4__currencies.sql",
            "V5__crystal_rebalance_receipt.sql",
            "V6__festival_tokens.sql"));
    var player = new UUID(0, 1);
    var match = new UUID(0, 2);
    var purchase = new UUID(0, 3);
    var payoutKey = PayoutService.key(match, player);
    var reason = PayoutService.reason(match, MatchStore.Outcome.WIN);

    try (var database = StormDatabase.open(directory.resolve("upgrade.db"));
        var old =
            new URLClassLoader(
                new URL[] {root.toUri().toURL()}, ClassLoader.getPlatformClassLoader())) {
      database.migrate("economy", old);
      database.migrate("rwf", old);
      database
          .write(dsl -> {
            dsl.execute(
                "INSERT INTO economy_account VALUES ('player', ?, 'rwf_credits', 10)",
                player.toString());
            dsl.execute(
                "INSERT INTO economy_account VALUES ('player', ?, 'crystals', 4)",
                player.toString());
            dsl.execute(
                "INSERT INTO economy_ledger (id, from_kind, from_id, to_kind, to_id, currency, amount, reason, at, idempotency_key) VALUES (8, 'server', 'server', 'player', ?, 'rwf_credits', 3, ?, 1, ?)",
                player.toString(),
                reason,
                payoutKey.toString());
            dsl.execute(
                "INSERT INTO economy_ledger (id, from_kind, from_id, to_kind, to_id, currency, amount, reason, at, idempotency_key) VALUES (9, 'player', ?, 'server', 'server', 'rwf_credits', 5, 'rwf:kit:archer', 1, ?)",
                player.toString(),
                purchase.toString());
            dsl.execute(
                "INSERT INTO economy_ledger (id, from_kind, from_id, to_kind, to_id, currency, amount, reason, at) VALUES (99, 'server', 'server', 'player', ?, 'crystals', 1, 'deleted', 1)",
                player.toString());
            dsl.execute("DELETE FROM economy_ledger WHERE id = 99");
            dsl.execute(
                "INSERT INTO rwf_match (id, map, started_at, ended_at, winner, humans, bots, recording_bytes, dropped_frames) VALUES (?, 'yard', 1, 2, 'RED', 1, 0, 0, 0)",
                match.toString());
            dsl.execute(
                "INSERT INTO rwf_match_player (match_id, player, team, kit, kills, deaths, result, currency, credits_owed, payout_status, credits_paid, assists) VALUES (?, ?, 'RED', 'trooper', 1, 0, 'WIN', 'rwf_credits', 3, 'PAYING', 0, 7)",
                match.toString(),
                player.toString());
            dsl.execute(
                "INSERT INTO rwf_kit_purchase VALUES (?, ?, 'archer', 'rwf_credits', 5, 'PENDING', 2, NULL)",
                purchase.toString(),
                player.toString());
            dsl.execute(
                "INSERT INTO rwf_match_event (match_id, seq, at, kind, data) VALUES (?, 1, 2, 'KILL', '{}')",
                match.toString());
            dsl.execute(
                "INSERT INTO rwf_snapshots (player, scope, world, x, y, z, yaw, pitch, health, food, saturation, exhaustion, game_mode, level, progress, total_experience, inventory, taken_at) VALUES (?, 'rwf', 'world', 0, 64, 0, 0, 0, 20, 20, 5, 0, 'SURVIVAL', 0, 0, 0, X'0102', 1)",
                player.toString());
            dsl.execute(
                "INSERT INTO rwf_snapshot_effects VALUES (?, 0, 'SPEED', 0, 20, 0, 1, 1)",
                player.toString());
            return true;
          })
          .join();
      // Upgrade an existing V4 ledger through the independently shipped festival migration,
      // then retain its third currency and receipt through the Search and Destroy rename.
      try (var festival =
          new URLClassLoader(
              new URL[] {festivalRoot.toUri().toURL()}, ClassLoader.getPlatformClassLoader())) {
        database.migrate("economy", festival);
      }
      var festivalKey = new UUID(0, 4);
      database
          .write(dsl -> {
            dsl.execute(
                "INSERT INTO economy_account VALUES ('player', ?, 'festival_tokens', 12)",
                player.toString());
            dsl.execute(
                "INSERT INTO economy_ledger (id, from_kind, from_id, to_kind, to_id, currency, amount, reason, at, idempotency_key) VALUES (10, 'server', 'server', 'player', ?, 'festival_tokens', 12, 'festival', 1, ?)",
                player.toString(),
                festivalKey.toString());
            return true;
          })
          .join();
      database.migrate("economy", getClass().getClassLoader());
      database.migrate("rwf", getClass().getClassLoader());

      var ledger =
          new JooqLedgerStore(
              database, InstantSource.fixed(Instant.EPOCH), TransferRules.standard());
      var account = new AccountId.Player(player);
      assertThat(ledger.balance(account, CurrencyId.SND_CREDITS).join())
          .isEqualTo(Money.sndCredits(10));
      assertThat(ledger.balance(account, CurrencyId.CRYSTALS).join()).isEqualTo(Money.crystals(4));
      assertThat(ledger.balance(account, CurrencyId.FESTIVAL_TOKENS).join())
          .isEqualTo(Money.festivalTokens(12));
      assertThat(ledger.receiptFor(festivalKey).join().orElseThrow().amount())
          .isEqualTo(Money.festivalTokens(12));
      assertThat(
              ledger
                  .transferOnce(
                      new KeyedTransfer(
                          payoutKey, new AccountId.Server(), account, Money.sndCredits(3), reason))
                  .join())
          .isInstanceOf(Result.Ok.class);
      assertThat(
              ledger
                  .transferOnce(
                      new KeyedTransfer(
                          purchase,
                          account,
                          new AccountId.Server(),
                          Money.sndCredits(5),
                          "rwf:kit:archer"))
                  .join())
          .isInstanceOf(Result.Ok.class);
      assertThat(ledger.balance(account, CurrencyId.SND_CREDITS).join())
          .isEqualTo(Money.sndCredits(10));
      assertThat(
              database
                  .read(dsl ->
                      Objects.requireNonNull(
                          dsl.fetchValue("SELECT count(*) FROM economy_ledger", Integer.class)))
                  .join())
          .isEqualTo(3);
      assertThat(
              database
                  .read(dsl ->
                      Objects.requireNonNull(
                          dsl.fetch("SELECT seq FROM sqlite_sequence WHERE name = 'economy_ledger'")
                              .getFirst()
                              .get(0, Long.class)))
                  .join())
          .isEqualTo(99L);
      assertThat(
              database
                  .read(dsl ->
                      Objects.requireNonNull(
                          dsl.fetchValue(
                              "SELECT currency || ':' || payout_status || ':' || assists FROM snd_match_player",
                              String.class)))
                  .join())
          .isEqualTo("snd_credits:PAYING:7");
      assertThat(
              database
                  .read(dsl ->
                      Objects.requireNonNull(
                          dsl.fetch(
                                  "SELECT currency || ':' || status FROM snd_kit_purchase WHERE id = ?",
                                  purchase.toString())
                              .getFirst()
                              .get(0, String.class)))
                  .join())
          .isEqualTo("snd_credits:PENDING");
      assertThat(new JooqKitStore(database).pending().join()).hasSize(1);
      assertThat(database.read(dsl -> dsl.fetch("PRAGMA foreign_key_check")).join()).isEmpty();
      assertThat(database.read(dsl -> dsl.fetch("SELECT * FROM snd_snapshot_effects")).join())
          .hasSize(1);
      assertThat(database.read(dsl -> dsl.fetch("SELECT * FROM snd_match_event")).join())
          .hasSize(1);
    }
  }

  private void copy(Path root, String module, List<String> names) throws Exception {
    var target = root.resolve("db/migration/" + module);
    Files.createDirectories(target);
    for (var name : names) {
      try (var input =
          Objects.requireNonNull(
              getClass().getResourceAsStream("/db/migration/" + module + "/" + name))) {
        Files.copy(input, target.resolve(name));
      }
    }
  }
}
