package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.mojang.brigadier.arguments.BoolArgumentType;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.snd.app.BotDifficulty;
import com.shepherdjerred.thestorm.snd.app.BotSettings;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.OptionalInt;
import org.bukkit.command.CommandSender;

/** Operator controls for the same options the lobby host can edit. */
record SndBotCommands(MatchRunner runner, int maxCombatants) {
  LiteralArgumentBuilder<CommandSourceStack> node() {
    var difficulty = Commands.literal("difficulty");
    for (var tier : BotDifficulty.values()) {
      difficulty.then(
          Commands.literal(tier.key())
              .executes(
                  call -> save(call.getSource().getSender(), selected().withDifficulty(tier))));
    }
    var count =
        Commands.literal("count")
            .then(
                Commands.literal("auto")
                    .executes(call ->
                        save(
                            call.getSource().getSender(),
                            selected().withCount(OptionalInt.empty()))))
            .then(
                Commands.argument("amount", IntegerArgumentType.integer(0, maxCombatants))
                    .executes(call ->
                        save(
                            call.getSource().getSender(),
                            selected()
                                .withCount(
                                    OptionalInt.of(
                                        IntegerArgumentType.getInteger(call, "amount"))))));
    return Commands.literal("bots")
        .requires(source -> source.getSender().hasPermission(SndPermissions.RUN))
        .then(difficulty)
        .then(count)
        .then(cheats())
        .then(
            Commands.literal("reset")
                .executes(call -> save(call.getSource().getSender(), BotSettings.DEFAULT)));
  }

  private LiteralArgumentBuilder<CommandSourceStack> cheats() {
    var choices = Commands.literal("cheat");
    for (var cheat : BotCheats.Cheat.values()) {
      choices.then(
          Commands.literal(cheat.key())
              .then(
                  Commands.argument("enabled", BoolArgumentType.bool())
                      .executes(call ->
                          setCheat(
                              call.getSource().getSender(),
                              cheat,
                              BoolArgumentType.getBool(call, "enabled")))));
    }
    return choices;
  }

  private int setCheat(CommandSender sender, BotCheats.Cheat cheat, boolean enabled) {
    if (!runner.features().botCheats()) {
      Texts.error(sender, SndCopy.adminBotCheatsUnavailable());
      return 0;
    }
    return save(sender, selected().withCheats(selected().cheats().with(cheat, enabled)));
  }

  private BotSettings selected() {
    return runner.session().selected();
  }

  private int save(CommandSender sender, BotSettings settings) {
    runner.session().override(settings);
    Texts.info(
        sender,
        SndCopy.adminBotSettingsSaved(
            settings.difficulty().displayName(),
            settings.populationLabel(),
            BotCopy.cheatList(settings.cheats())));
    return 1;
  }
}
