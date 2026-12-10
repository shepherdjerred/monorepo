package com.shepherdjerred.thestorm.mobs.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.BeginnerXpBonus;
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
                sender.sendMessage("Only players have beginner's luck.");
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
                              player.sendMessage(
                                  "Your beginner protection is still loading. Try again shortly.");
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
    if (!status.enabled()) return "Beginner's luck is off.";
    if (!status.protectsFromNpcs())
      return "Beginner's luck has ended. Wilderness combat is at normal difficulty.";
    var phase = status.active().compareTo(status.calmFor()) < 0 ? "calm" : "easing off";
    var lines =
        new StringBuilder()
            .append("Beginner's luck: ")
            .append(phase)
            .append(", ")
            .append(hours(status.normalAfter().minus(status.active())))
            .append(" active hours left.\nYou take ")
            .append(percent(status.damageMultiplier()))
            .append("% of ordinary mob damage.\nAt most ")
            .append(status.mobCap())
            .append(" wilderness mobs can gather near you or fight you at once.");
    xp.filter(bonus -> bonus.full() > 0)
        .ifPresent(bonus ->
            lines
                .append("\nSkills below level ")
                .append(bonus.belowLevel())
                .append(" earn +")
                .append(percent(bonus.at(status)))
                .append("% XP."));
    return lines.append("\nYou and survival NPCs cannot hurt each other until it ends.").toString();
  }

  private static long percent(double fraction) {
    return Math.round(fraction * 100);
  }

  private static String hours(Duration duration) {
    return String.format(Locale.ROOT, "%.1f", duration.toMillis() / 3_600_000.0);
  }
}
