package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.place.DurationText;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.util.Locale;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.entity.Player;

/** Configured rules, personal status and command help without executing a teleport. */
final class TeleportInfoCommands {
  private final PaperRuntime runtime;
  private final TeleportTravel travel;

  TeleportInfoCommands(PaperRuntime runtime, TeleportTravel travel) {
    this.runtime = runtime;
    this.travel = travel;
  }

  void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal("tpinfo")
            .executes(context -> Cmd.asPlayer(context, player -> show(player, Optional.empty())))
            .then(
                Commands.argument("category", word())
                    .suggests((context, builder) -> {
                      for (var kind : TeleportKind.values()) {
                        builder.suggest(kind.id());
                      }
                      builder.suggest("tpahere");
                      return builder.buildFuture();
                    })
                    .executes(context ->
                        Cmd.asPlayer(
                            context, player -> category(player, Cmd.string(context, "category")))))
            .build());
  }

  private void category(Player player, String name) {
    var normalized = name.toLowerCase(Locale.ROOT);
    var id = normalized.equals("tpahere") ? "tpa" : normalized;
    for (var kind : TeleportKind.values()) {
      if (kind.id().equals(id)) {
        show(player, Optional.of(kind));
        return;
      }
    }
    Say.error(player, Say.TELEPORT, EssentialsCopy.tpinfoUsageError());
  }

  private void show(Player player, Optional<TeleportKind> selected) {
    runtime.onMain(
        travel.status(player),
        "loading teleport information",
        status -> describe(player, status, selected),
        failure -> Say.error(player, Say.TELEPORT, EssentialsCopy.tpinfoLoadFailed()));
  }

  private static void describe(
      Player player, TeleportTravel.Status status, Optional<TeleportKind> selected) {
    Say.info(player, Say.TELEPORT, EssentialsCopy.tpinfoHeader());
    var ramp = status.rules().ramp();
    Say.info(
        player,
        Say.TELEPORT,
        EssentialsCopy.tpinfoSurchargeRule(
            ramp.crystalsPerTrip(),
            ramp.maximumSurcharge(),
            DurationText.format(ramp.resetAfter())));
    ramp.resetAt(status.history())
        .filter(status.now()::isBefore)
        .ifPresent(reset ->
            Say.info(
                player,
                Say.TELEPORT,
                EssentialsCopy.tpinfoSurchargeReset(
                    DurationText.format(Duration.between(status.now(), reset)))));
    for (var kind : TeleportKind.values()) {
      if (selected.isEmpty() || selected.orElseThrow() == kind) {
        line(player, status, kind);
      }
    }
    describeFreeSpawn(player, status, selected);
    if (status.now().isBefore(status.rtpFreeUntil())) {
      Say.info(
          player,
          Say.TELEPORT,
          EssentialsCopy.tpinfoRtpFreeRemaining(
              DurationText.format(Duration.between(status.now(), status.rtpFreeUntil()))));
    }
  }

  private static void describeFreeSpawn(
      Player player, TeleportTravel.Status status, Optional<TeleportKind> selected) {
    var freeSpawn = status.rules().freeSpawn();
    if (status.freeExempt()
        || freeSpawn.perDay() == 0
        || (selected.isPresent() && selected.orElseThrow() != TeleportKind.SPAWN)) {
      return;
    }
    var used = status.history().freeSpawnsOn(freeSpawn.dayOf(status.now()));
    if (used < freeSpawn.perDay()) {
      Say.info(player, Say.TELEPORT, EssentialsCopy.tpinfoSpawnFreeAvailable());
    } else {
      Say.info(
          player,
          Say.TELEPORT,
          EssentialsCopy.tpinfoSpawnFreeReset(
              DurationText.format(freeSpawn.timeUntilReset(status.now()))));
    }
  }

  private static void line(Player player, TeleportTravel.Status status, TeleportKind kind) {
    var quote = status.quote(kind);
    var price =
        quote.cost() == 0
            ? EssentialsCopy.tpinfoPriceFree()
            : EssentialsCopy.tpinfoPriceCrystals(quote.cost());
    var until = status.history().until(kind);
    var ready =
        status.now().isBefore(until)
            ? EssentialsCopy.tpinfoReadyIn(
                DurationText.format(Duration.between(status.now(), until)))
            : EssentialsCopy.tpinfoReadyNow();
    Say.info(
        player,
        Say.TELEPORT,
        EssentialsCopy.tpinfoLine(
            usage(kind), price, DurationText.format(quote.cooldown()), ready));
  }

  private static String usage(TeleportKind kind) {
    return switch (kind) {
      case SPAWN -> EssentialsCopy.tpinfoUsageSpawn();
      case HOME -> EssentialsCopy.tpinfoUsageHome();
      case BACK -> EssentialsCopy.tpinfoUsageBack();
      case WARP -> EssentialsCopy.tpinfoUsageWarp();
      case TPA -> EssentialsCopy.tpinfoUsageTpa();
      case RTP -> EssentialsCopy.tpinfoUsageRtp();
    };
  }

  static Component help(TeleportKind kind) {
    return Component.text(EssentialsCopy.tpinfoHelpButton(kind.id()))
        .clickEvent(ClickEvent.runCommand("/tpinfo " + kind.id()));
  }
}
