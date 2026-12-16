package com.shepherdjerred.thestorm.mobs.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.BeginnerXpBonus;
import com.shepherdjerred.thestorm.mobs.domain.MobsCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.util.Locale;
import java.util.Optional;
import org.bukkit.entity.Player;

/** Everyone may inspect their own protection; no permission or administrative mutation. */
final class BeginnerCommands {
  private BeginnerCommands() {}

  static void register(ModuleContext context, BeginnerStatus beginner, CommandRegistrar commands) {
    commands.register(
        Commands.literal("beginnersluck")
            .executes(command -> {
              var sender = command.getSource().getSender();
              if (!(sender instanceof Player player)) {
                sender.sendMessage(MobsCopy.commandPlayersOnly());
                return 0;
              }
              var _ =
                  beginner
                      .status(player.getUniqueId())
                      .whenCompleteAsync(
                          (status, failure) -> {
                            if (!player.isOnline()) return;
                            if (failure != null) {
                              context.logger().error("Could not read beginner status", failure);
                              player.sendMessage(MobsCopy.commandLoading());
                            } else
                              player.sendMessage(
                                  describe(status, context.services().find(BeginnerXpBonus.class)));
                          },
                          context.scheduler().mainThread());
              return 1;
            })
            .build());
  }

  /** The phase, current damage, mob cap, XP bonus, time left and the NPC truce. */
  static String describe(BeginnerStatus.Status status, Optional<BeginnerXpBonus> xp) {
    if (!status.enabled()) return MobsCopy.statusOff();
    if (!status.protectsFromNpcs()) return MobsCopy.statusEnded();
    var phase =
        status.active().compareTo(status.calmFor()) < 0
            ? MobsCopy.statusPhaseCalm()
            : MobsCopy.statusPhaseEasing();
    var lines =
        new StringBuilder()
            .append(
                MobsCopy.statusSummary(
                    phase,
                    hours(status.normalAfter().minus(status.active())),
                    percent(status.damageMultiplier()),
                    status.mobCap()));
    xp.filter(bonus -> bonus.full() > 0)
        .ifPresent(bonus ->
            lines.append(MobsCopy.statusXpLine(bonus.belowLevel(), percent(bonus.at(status)))));
    return lines.append(MobsCopy.statusNpcTruce()).toString();
  }

  private static long percent(double fraction) {
    return Math.round(fraction * 100);
  }

  private static String hours(Duration duration) {
    return String.format(Locale.ROOT, "%.1f", duration.toMillis() / 3_600_000.0);
  }
}
