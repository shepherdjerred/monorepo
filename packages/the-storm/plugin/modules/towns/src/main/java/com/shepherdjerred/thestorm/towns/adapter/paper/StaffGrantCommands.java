package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.IntegerArgumentType.getInteger;
import static com.mojang.brigadier.arguments.IntegerArgumentType.integer;
import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.StaffGrantService;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.StaffGrants;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.bukkit.command.CommandSender;

/**
 * {@code /town admin bonus} and {@code /camp admin}, for staff and the console. Members may be
 * offline. Every change is logged with who made it.
 */
final class StaffGrantCommands {
  private static final String NAME = "name";
  private static final int MAX_DAYS = 365;

  private final StaffGrantService grants;
  private final TownService towns;
  private final TownCommands.Services runtime;

  StaffGrantCommands(StaffGrantService grants, TownService towns, TownCommands.Services runtime) {
    this.grants = grants;
    this.towns = towns;
    this.runtime = runtime;
  }

  /** {@code bonus <town|camp> <chunks>}, under {@code /town admin}. */
  LiteralArgumentBuilder<CommandSourceStack> bonus() {
    return Commands.literal("bonus")
        .then(
            holding(town -> true)
                .then(
                    Commands.argument("chunks", integer(0, StaffGrants.MAX_BONUS))
                        .executes(context -> {
                          setBonus(
                              context.getSource().getSender(),
                              getString(context, NAME),
                              getInteger(context, "chunks"));
                          return Command.SINGLE_SUCCESS;
                        })));
  }

  /** {@code admin info|extend}, under {@code /camp}. */
  LiteralArgumentBuilder<CommandSourceStack> camp() {
    return Commands.literal("admin")
        .requires(source ->
            !com.shepherdjerred.thestorm.core.players.DelegatedCommand.active()
                && source.getSender().hasPermission(RegionCommands.ADMIN_PERMISSION))
        .then(
            Commands.literal("info")
                .then(
                    holding(Town::isCamp)
                        .executes(context -> {
                          info(context.getSource().getSender(), getString(context, NAME));
                          return Command.SINGLE_SUCCESS;
                        })))
        .then(
            Commands.literal("extend")
                .then(
                    holding(Town::isCamp)
                        .then(
                            Commands.argument("days", integer(1, MAX_DAYS))
                                .executes(context -> {
                                  extend(
                                      context.getSource().getSender(),
                                      getString(context, NAME),
                                      getInteger(context, "days"));
                                  return Command.SINGLE_SUCCESS;
                                }))));
  }

  private RequiredArgumentBuilder<CommandSourceStack, String> holding(Predicate<Town> offered) {
    return Commands.argument(NAME, word())
        .suggests((context, builder) -> {
          towns.settling().state().towns().stream()
              .filter(offered)
              .map(Town::name)
              .filter(
                  name -> name.toLowerCase(Locale.ROOT).startsWith(builder.getRemainingLowerCase()))
              .sorted(String.CASE_INSENSITIVE_ORDER)
              .forEach(builder::suggest);
          return builder.buildFuture();
        });
  }

  private void setBonus(CommandSender sender, String name, int chunks) {
    report(
        sender,
        grants.setBonus(name, chunks),
        town -> {
          runtime
              .logger()
              .info(
                  "town-bonus-set town={} townId={} chunks={} by={}",
                  town.name(),
                  town.id(),
                  chunks,
                  sender.getName());
          sender.sendMessage(
              Notices.success(TownsCopy.adminBonusSet(town.name(), chunks, towns.maxClaims(town))));
        });
  }

  private void extend(CommandSender sender, String name, int days) {
    report(
        sender,
        grants.extend(name, days),
        camp -> {
          var until = minute(grants.lapsesAt(camp));
          runtime
              .logger()
              .info(
                  "camp-extended camp={} campId={} days={} until={} by={}",
                  camp.name(),
                  camp.id(),
                  days,
                  until,
                  sender.getName());
          sender.sendMessage(Notices.success(TownsCopy.adminCampExtended(camp.name(), until)));
        });
  }

  private void info(CommandSender sender, String name) {
    switch (grants.camp(name)) {
      case Result.Ok<Town, List<TownProblem>>(var camp) ->
          sender.sendMessage(
              Notices.info(
                  TownsCopy.adminCampInfo(
                      camp.name(),
                      camp.members().size(),
                      towns.settling().state().claimCount(camp.id()),
                      towns.maxClaims(camp),
                      camp.lastActive().map(StaffGrantCommands::minute).orElseThrow(),
                      minute(grants.lapsesAt(camp)))));
      case Result.Err<Town, List<TownProblem>>(var problems) -> refuse(sender, problems);
    }
  }

  private void report(
      CommandSender sender,
      Result<Change<Town>, List<TownProblem>> result,
      Consumer<Town> success) {
    switch (result) {
      case Result.Ok<Change<Town>, List<TownProblem>>(var change) -> {
        var _ =
            change
                .saved()
                .whenCompleteAsync(
                    (ok, failure) -> {
                      if (failure == null) {
                        success.accept(change.value());
                        return;
                      }
                      runtime.logger().error("A staff grant failed; it was undone", failure);
                      sender.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                    },
                    runtime.scheduler().mainThread());
      }
      case Result.Err<Change<Town>, List<TownProblem>>(var problems) -> refuse(sender, problems);
    }
  }

  private static void refuse(CommandSender sender, List<TownProblem> problems) {
    problems.forEach(problem -> sender.sendMessage(Notices.error(Explanations.explain(problem))));
  }

  /** {@code at} in UTC to the minute, such as 2027-01-08T14:05Z. */
  private static String minute(Instant at) {
    return at.truncatedTo(ChronoUnit.MINUTES).toString().replace(":00Z", "Z");
  }
}
