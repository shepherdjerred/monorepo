package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.LongArgumentType.getLong;
import static com.mojang.brigadier.arguments.LongArgumentType.longArg;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.Treasury;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.treasury.TreasuryProblem;
import com.shepherdjerred.thestorm.towns.domain.treasury.TreasuryRules;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Function;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.entity.Player;

/**
 * {@code /town deposit <amount>}, {@code /town withdraw <amount>} (owners and assistants) and
 * {@code /town balance}: the town's treasury, an economy account.
 */
final class TreasuryCommands {

  private static final String AMOUNT = "amount";

  private final Treasury treasury;
  private final TownService towns;
  private final TownReview<Payment> reviews;
  private final Map<UUID, Long> requests = new HashMap<>();

  private record Payment(long amount, Money balance) {}

  private final MoneyFormatter crystals;
  private final ComponentLogger logger;

  TreasuryCommands(
      TownService towns, Treasury treasury, MoneyFormatter crystals, ComponentLogger logger) {
    this.treasury = treasury;
    this.towns = towns;
    reviews = new TownReview<>(towns.settling(), this::pay);
    this.crystals = crystals;
    this.logger = logger;
  }

  /** Adds the treasury subcommands to {@code /town}. */
  void attach(LiteralArgumentBuilder<CommandSourceStack> town) {
    for (var alias : List.of("deposit", "dep")) town.then(movement(alias, "deposit"));
    for (var alias : List.of("withdraw", "wd")) town.then(movement(alias, "withdraw"));
    for (var alias : List.of("balance", "bal")) {
      town.then(
          Commands.literal(alias)
              .executes(context -> TownCommands.asPlayer(context, this::balance)));
    }
  }

  private LiteralArgumentBuilder<CommandSourceStack> movement(String alias, String action) {
    return Commands.literal(alias)
        .then(
            Commands.argument(AMOUNT, longArg(1))
                .executes(ctx ->
                    TownCommands.asPlayer(
                        ctx, p -> preview(p, action, getLong(ctx, AMOUNT), LandPrompt.CHAT))))
        .then(
            Commands.literal("confirm")
                .executes(ctx -> TownCommands.asPlayer(ctx, p -> reviews.chat(p, action))))
        .then(
            Commands.literal("cancel")
                .executes(ctx ->
                    TownCommands.asPlayer(
                        ctx,
                        p -> {
                          requests.remove(p.getUniqueId());
                          reviews.cancel(p);
                          p.sendMessage(Notices.info(TownsCopy.landCancelled()));
                        })));
  }

  void preview(Player actor, String action, long amount, LandPrompt surface) {
    if (DelegatedCommand.active()) return;
    reviews.cancel(actor);
    var id = actor.getUniqueId();
    requests.remove(id);
    var state = towns.settling().state();
    var allowed =
        "withdraw".equals(action)
            ? TreasuryRules.withdrawer(id, state)
            : TreasuryRules.member(id, state);
    switch (allowed) {
      case Result.Err<Town, TreasuryProblem>(var problem) ->
          actor.sendMessage(Notices.error(explain(problem)));
      case Result.Ok<Town, TreasuryProblem>(var town) -> {
        var token = towns.settling().clocks().random().nextLong();
        requests.put(id, token);
        read(
            actor,
            town,
            () -> requests.remove(id, token),
            balance -> {
              var selection =
                  new TownReview.Selection<>(action, town, new Payment(amount, balance));
              quote(actor, selection, surface);
            });
      }
    }
  }

  private void quote(Player actor, TownReview.Selection<Payment> selection, LandPrompt surface) {
    var payment = selection.value();
    var balance = payment.balance().amount();
    var amount = payment.amount();
    boolean withdraw = "withdraw".equals(selection.action());
    if (amount <= 0 || (!withdraw && amount > Long.MAX_VALUE - balance)) {
      actor.sendMessage(Notices.error(TownsCopy.rosterInvalid()));
      return;
    }
    if (withdraw && amount > balance) {
      actor.sendMessage(
          Notices.error(TownsCopy.explainTreasuryInsufficient(crystals.words(payment.balance()))));
      return;
    }
    var before = crystals.words(payment.balance());
    var after = crystals.words(Money.crystals(withdraw ? balance - amount : balance + amount));
    var cost = crystals.words(Money.crystals(amount));
    var name = selection.town().name();
    var details =
        withdraw
            ? TownsCopy.rosterWithdrawReview(cost, name, before, after)
            : TownsCopy.rosterDepositReview(cost, name, before, after);
    reviews.show(
        actor,
        selection,
        Duration.ofSeconds(30),
        new TownReview.Prompt(surface, details, TownsCopy.rosterHint(selection.action())));
  }

  private void pay(Player actor, TownReview.Selection<Payment> review) {
    read(
        actor,
        review.town(),
        balance -> {
          if (!balance.equals(review.value().balance())) {
            actor.sendMessage(Notices.error(TownsCopy.rosterChanged()));
            return;
          }
          if ("withdraw".equals(review.action())) withdraw(actor, review.value().amount());
          else deposit(actor, review.value().amount());
        });
  }

  void read(Player actor, Town town, Consumer<Money> then) {
    read(actor, town, () -> true, then);
  }

  private void read(Player actor, Town town, BooleanSupplier current, Consumer<Money> then) {
    var id = actor.getUniqueId();
    var _ =
        treasury
            .balance(id)
            .whenCompleteAsync(
                (result, error) -> {
                  if (!current.getAsBoolean() || !actor.isOnline()) return;
                  if (error != null) {
                    logger.error("Treasury balance failed", error);
                    actor.sendMessage(Notices.error(TownsCopy.townTreasuryFailed()));
                  } else if (towns.settling().isPlayerBusy(id)
                      || towns.settling().state().townOf(id).filter(town::equals).isEmpty()) {
                    TownReview.stale(actor);
                  } else {
                    switch (result) {
                      case Result.Ok<Money, TreasuryProblem>(var balance) -> then.accept(balance);
                      case Result.Err<Money, TreasuryProblem>(var problem) ->
                          actor.sendMessage(Notices.error(explain(problem)));
                    }
                  }
                },
                towns.settling().clocks().mainThread());
  }

  String balanceText(Money balance) {
    return TownsCopy.townTreasuryBalance(crystals.words(balance));
  }

  private void deposit(Player player, long amount) {
    answer(
        player,
        treasury.deposit(player.getUniqueId(), Money.crystals(amount)),
        receipt -> TownsCopy.townTreasuryDeposited(crystals.words(receipt.amount())));
  }

  private void withdraw(Player player, long amount) {
    answer(
        player,
        treasury.withdraw(player.getUniqueId(), Money.crystals(amount)),
        receipt -> TownsCopy.townTreasuryWithdrawn(crystals.words(receipt.amount())));
  }

  void balance(Player player) {
    answer(player, treasury.balance(player.getUniqueId()), this::balanceText);
  }

  private <T> void answer(
      Player player,
      CompletableFuture<Result<T, TreasuryProblem>> pending,
      Function<T, String> success) {
    var _ =
        pending.whenCompleteAsync(
            (result, failure) -> {
              if (failure != null) {
                logger.error("A treasury request failed", failure);
                player.sendMessage(Notices.error(TownsCopy.townTreasuryFailed()));
                return;
              }
              switch (result) {
                case Result.Ok<T, TreasuryProblem>(var value) ->
                    player.sendMessage(Notices.success(success.apply(value)));
                case Result.Err<T, TreasuryProblem>(var problem) ->
                    player.sendMessage(Notices.error(explain(problem)));
              }
            },
            towns.settling().clocks().mainThread());
  }

  private String explain(TreasuryProblem problem) {
    return switch (problem) {
      case TreasuryProblem.NotInTown() -> TownsCopy.explainTreasuryNotInTown();
      case TreasuryProblem.TownsOnly() -> TownsCopy.explainTreasuryTownsOnly();
      case TreasuryProblem.CannotWithdraw(var _) -> TownsCopy.explainTreasuryCannotWithdraw();
      case TreasuryProblem.Insufficient(var balance) ->
          TownsCopy.explainTreasuryInsufficient(crystals.words(Money.crystals(balance)));
      case TreasuryProblem.Busy() -> TownsCopy.explainTreasuryBusy();
    };
  }
}
