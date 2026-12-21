package com.shepherdjerred.thestorm.economy.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.domain.TransferRules;
import java.io.InputStream;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * V6 rebuilds the balance and ledger tables so Festival Tokens pass their currency check. Every
 * account, balance, ledger row, idempotency key and the ledger's id sequence must survive
 * unchanged, in every currency.
 */
final class FestivalTokensMigrationTest {

  private static final List<String> BEFORE_TOKENS =
      List.of(
          "V1__ledger.sql",
          "V2__player_names.sql",
          "V3__idempotent_transfers.sql",
          "V4__currencies.sql");
  private static final Instant NOW = Instant.parse("2026-12-24T00:00:00Z");
  private static final String ALICE = new UUID(7, 1).toString();
  private static final String BOB = new UUID(7, 2).toString();

  @TempDir Path directory;

  private StormDatabase database;

  @BeforeEach
  void openAtVersionFour() throws Exception {
    var migrations = directory.resolve("v4/db/migration/economy");
    Files.createDirectories(migrations);
    for (var name : BEFORE_TOKENS) {
      try (InputStream in =
          Objects.requireNonNull(
              FestivalTokensMigrationTest.class.getResourceAsStream(
                  "/db/migration/economy/" + name),
              name)) {
        Files.copy(in, migrations.resolve(name));
      }
    }
    database = StormDatabase.open(directory.resolve("t.db"));
    try (var v4 =
        new URLClassLoader(
            new java.net.URL[] {directory.resolve("v4").toUri().toURL()},
            ClassLoader.getPlatformClassLoader())) {
      database.migrate("economy", v4);
    }
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private void sql(String statement, Object... bindings) throws Exception {
    await(database.write(dsl -> dsl.execute(statement, bindings)));
  }

  private List<List<Object>> rows(String query) throws Exception {
    return await(
        database.read(dsl ->
            dsl.fetch(query).stream().map(record -> Arrays.asList(record.intoArray())).toList()));
  }

  /** Stop at V6 so later currency renames cannot change the historical V6 contract. */
  private void migrateThroughFestivalTokens() throws Exception {
    var root = directory.resolve("v6");
    var migrations = root.resolve("db/migration/economy");
    Files.createDirectories(migrations);
    var names = new java.util.ArrayList<>(BEFORE_TOKENS);
    names.add("V5__crystal_rebalance_receipt.sql");
    names.add("V6__festival_tokens.sql");
    for (var name : names) {
      try (InputStream in =
          Objects.requireNonNull(
              FestivalTokensMigrationTest.class.getResourceAsStream(
                  "/db/migration/economy/" + name),
              name)) {
        Files.copy(in, migrations.resolve(name));
      }
    }
    try (var throughV6 =
        new URLClassLoader(
            new java.net.URL[] {root.toUri().toURL()}, ClassLoader.getPlatformClassLoader())) {
      database.migrate("economy", throughV6);
    }
  }

  private void seedVersionFour() throws Exception {
    sql(
        "INSERT INTO economy_account (kind, id, currency, balance) VALUES"
            + " ('player', ?, 'crystals', 500), ('player', ?, 'rwf_credits', 30),"
            + " ('player', ?, 'crystals', 75), ('town', 'town-1', 'crystals', 900)",
        ALICE,
        ALICE,
        BOB);
    sql(
        "INSERT INTO economy_ledger (from_kind, from_id, to_kind, to_id, currency, amount,"
            + " reason, at, idempotency_key) VALUES"
            + " ('server', 'server', 'player', ?, 'crystals', 500, 'welcome', 1, ?),"
            + " ('server', 'server', 'player', ?, 'rwf_credits', 30, 'rwf:win', 2, NULL),"
            + " ('player', ?, 'town', 'town-1', 'crystals', 900, 'deposit', 3, NULL),"
            + " ('server', 'server', 'player', ?, 'crystals', 1, 'rolled-back', 4, NULL)",
        ALICE,
        new UUID(9, 1).toString(),
        ALICE,
        BOB,
        BOB);
    // A hand-reverted transfer leaves the sequence above max(id).
    sql("DELETE FROM economy_ledger WHERE reason = 'rolled-back'");
  }

  @Test
  void theMigrationKeepsEveryRowInEveryCurrency() throws Exception {
    seedVersionFour();
    var accounts =
        "SELECT kind, id, currency, balance FROM economy_account ORDER BY kind, id, currency";
    var ledger =
        "SELECT id, from_kind, from_id, to_kind, to_id, currency, amount, reason, at,"
            + " idempotency_key FROM economy_ledger ORDER BY id";
    var sequence = "SELECT seq FROM sqlite_sequence WHERE name = 'economy_ledger'";
    var accountsBefore = rows(accounts);
    var ledgerBefore = rows(ledger);
    var sequenceBefore = rows(sequence);
    assertThat(accountsBefore).hasSize(4);
    assertThat(ledgerBefore).hasSize(3);
    assertThat(sequenceBefore).containsExactly(List.of(4));

    migrateThroughFestivalTokens();

    assertThat(rows(accounts)).isEqualTo(accountsBefore);
    assertThat(rows(ledger)).isEqualTo(ledgerBefore);
    assertThat(rows(sequence)).isEqualTo(sequenceBefore);
    assertThat(rows("SELECT name FROM sqlite_master WHERE name LIKE '%_v5'")).isEmpty();
  }

  @Test
  void tokensMoveThroughTheMigratedLedgerAndUnknownCurrenciesStillFail() throws Exception {
    seedVersionFour();
    migrateThroughFestivalTokens();
    sql(
        "INSERT INTO economy_account (kind, id, currency, balance)"
            + " VALUES ('player', ?, 'festival_tokens', 12)",
        ALICE);
    sql(
        "INSERT INTO economy_ledger (from_kind, from_id, to_kind, to_id, currency, amount,"
            + " reason, at, idempotency_key) VALUES"
            + " ('server', 'server', 'player', ?, 'festival_tokens', 12, 'event', 5, NULL)",
        ALICE);
    database.migrate("economy", FestivalTokensMigrationTest.class.getClassLoader());
    var store = new JooqLedgerStore(database, InstantSource.fixed(NOW), TransferRules.standard());
    var alice = new AccountId.Player(UUID.fromString(ALICE));

    var paid =
        await(store.transfer(new AccountId.Server(), alice, Money.vigilEmbers(8), "winter_vigil"));

    var receipt = ((Result.Ok<Receipt, EconomyError>) paid).value();
    assertThat(receipt.transactionId()).isEqualTo(6);
    assertThat(await(store.balance(alice, CurrencyId.VIGIL_EMBERS)))
        .isEqualTo(Money.vigilEmbers(20));
    assertThat(await(store.balance(alice, CurrencyId.CRYSTALS))).isEqualTo(Money.crystals(500));
    assertThat(await(store.balance(alice, CurrencyId.SND_CREDITS))).isEqualTo(Money.sndCredits(30));
    assertThat(await(store.receiptFor(new UUID(9, 1))).orElseThrow().amount())
        .isEqualTo(Money.crystals(500));
    assertThatThrownBy(() ->
            sql(
                "INSERT INTO economy_account (kind, id, currency, balance)"
                    + " VALUES ('player', 'x', 'shards', 1)"))
        .isInstanceOf(ExecutionException.class)
        .hasMessageContaining("CHECK");
  }
}
