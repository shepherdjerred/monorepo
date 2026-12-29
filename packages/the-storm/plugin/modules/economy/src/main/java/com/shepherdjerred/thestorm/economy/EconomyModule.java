package com.shepherdjerred.thestorm.economy;

import static com.shepherdjerred.thestorm.economy.adapter.db.generated.Tables.ECONOMY_REBALANCE_RECEIPT;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.economy.adapter.db.JooqEconomyStatsRead;
import com.shepherdjerred.thestorm.economy.adapter.db.JooqLedgerStore;
import com.shepherdjerred.thestorm.economy.adapter.paper.EconomyPaper;
import com.shepherdjerred.thestorm.economy.app.ConfiguredMoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.CrystalRebalance;
import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.economy.app.LedgerWallets;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.PlayerLeaderboard;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.economy.domain.EconomyConfig;
import com.shepherdjerred.thestorm.economy.domain.TransferRules;
import java.time.Instant;

/**
 * The economy: balances in every currency, the transfer ledger, the starting balance and the money
 * commands. Publishes {@link Wallets}, {@link PlayerLeaderboard}, {@link MoneyFormatter} and {@link
 * EarningTips} for other modules.
 */
public final class EconomyModule implements StormModule {

  @Override
  public String id() {
    return "economy";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("economy.yml", EconomyConfig.class);
    context.database().migrate(id(), EconomyModule.class.getClassLoader());
    var cutover =
        context
            .database()
            .read(dsl ->
                dsl.selectFrom(ECONOMY_REBALANCE_RECEIPT)
                    .where(ECONOMY_REBALANCE_RECEIPT.ID.eq(1))
                    .fetchOptional(row -> Instant.ofEpochMilli(row.getAppliedAt())));
    context.services().provide(CrystalRebalance.class, cutover::copy);
    var store = new JooqLedgerStore(context.database(), context.time(), TransferRules.standard());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(id(), store::reset);
    var wallets = new LedgerWallets(store, config.startingCrystals());
    context.services().provide(Wallets.class, wallets);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.economy.app.TransactionalPayments.class,
            store::transferOnce);
    context.services().provide(PlayerLeaderboard.class, wallets::leaderboard);
    context.services().provide(MoneyFormatter.class, new ConfiguredMoneyFormatter(config.format()));
    context
        .services()
        .provide(EconomyStatsRead.class, new JooqEconomyStatsRead(context.database()));
    context.services().provide(EarningTips.class, new EarningTips(context.time()));
    EconomyPaper.install(context, wallets, config);
  }
}
