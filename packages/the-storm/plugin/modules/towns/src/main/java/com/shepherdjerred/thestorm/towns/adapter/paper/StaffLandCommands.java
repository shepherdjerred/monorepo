package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.IntegerArgumentType.getInteger;
import static com.mojang.brigadier.arguments.IntegerArgumentType.integer;
import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.StaffLandService;
import com.shepherdjerred.thestorm.towns.app.StaffLandService.Operation;
import com.shepherdjerred.thestorm.towns.app.StaffLandService.Preview;
import com.shepherdjerred.thestorm.towns.app.StaffLandService.Selection;
import com.shepherdjerred.thestorm.towns.app.StaffLandService.Square;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** Console and staff preview coordinate-based edits under the existing town admin permission. */
final class StaffLandCommands {
  private static final String HOLDING = "holding";
  private static final String WORLD = "world";
  private static final String X = "chunkX";
  private static final String Z = "chunkZ";
  private static final String RADIUS = "radius";
  private static final int WORLD_EDGE_CHUNK = 1_875_000;

  private final TownService towns;
  private final StaffLandService land;
  private final TownCommands.Services runtime;
  private final Map<String, Pending> pending = new HashMap<>();

  private record Pending(Instant expires, Preview preview) {}

  StaffLandCommands(TownService towns, TownCommands.Services runtime) {
    this.towns = towns;
    land = towns.staffLand();
    this.runtime = runtime;
  }

  LiteralArgumentBuilder<CommandSourceStack> edit(Operation operation) {
    var coordinates =
        Commands.argument(X, integer(-WORLD_EDGE_CHUNK, WORLD_EDGE_CHUNK - 1))
            .then(
                Commands.argument(Z, integer(-WORLD_EDGE_CHUNK, WORLD_EDGE_CHUNK - 1))
                    .executes(ctx -> preview(ctx, operation, 0, false))
                    .then(
                        Commands.literal("override")
                            .executes(ctx -> preview(ctx, operation, 0, true)))
                    .then(
                        Commands.argument(RADIUS, integer(0, towns.land().policy().maxRadius()))
                            .executes(
                                ctx -> preview(ctx, operation, getInteger(ctx, RADIUS), false))
                            .then(
                                Commands.literal("override")
                                    .executes(ctx ->
                                        preview(ctx, operation, getInteger(ctx, RADIUS), true)))));
    return Commands.literal(operation(operation))
        .then(
            Commands.argument(HOLDING, word())
                .suggests((ctx, builder) -> {
                  towns.settling().state().towns().stream()
                      .filter(town -> !town.historicalCustody())
                      .map(Town::name)
                      .filter(value ->
                          value
                              .toLowerCase(Locale.ROOT)
                              .startsWith(builder.getRemainingLowerCase()))
                      .sorted(String.CASE_INSENSITIVE_ORDER)
                      .forEach(builder::suggest);
                  return builder.buildFuture();
                })
                .then(Commands.argument(WORLD, word()).then(coordinates)));
  }

  LiteralArgumentBuilder<CommandSourceStack> confirm() {
    return Commands.literal("confirm-land")
        .executes(ctx -> {
          apply(ctx.getSource().getSender());
          return Command.SINGLE_SUCCESS;
        });
  }

  private int preview(
      CommandContext<CommandSourceStack> ctx, Operation operation, int radius, boolean override) {
    var sender = ctx.getSource().getSender();
    var key = actorKey(sender);
    var now = now();
    pending.values().removeIf(review -> !now.isBefore(review.expires()));
    pending.remove(key);
    var chunk = new ChunkPos(getString(ctx, WORLD), getInteger(ctx, X), getInteger(ctx, Z));
    var selection =
        new Selection(operation, getString(ctx, HOLDING), new Square(chunk, radius), override);
    return switch (land.preview(selection)) {
      case Result.Err<Preview, List<ClaimProblem>>(var problems) -> {
        refuse(sender, problems);
        yield 0;
      }
      case Result.Ok<Preview, List<ClaimProblem>>(var plan) -> {
        var window = TownAdminCommands.CONFIRM_WINDOW;
        pending.put(key, new Pending(now.plus(window), plan));
        if (override) sender.sendMessage(Notices.info(TownsCopy.adminLandOverride()));
        sender.sendMessage(
            Notices.info(
                TownsCopy.adminLandPreview(
                    operation(operation),
                    plan.count(),
                    plan.name(),
                    chunk.world(),
                    chunk.x(),
                    chunk.z(),
                    radius,
                    window.toSeconds())));
        yield Command.SINGLE_SUCCESS;
      }
    };
  }

  private void apply(CommandSender sender) {
    var review = pending.remove(actorKey(sender));
    if (review == null || !now().isBefore(review.expires())) {
      sender.sendMessage(Notices.error(TownsCopy.adminLandNothingPending()));
      return;
    }
    if (!clear(sender, review.preview())) return;
    switch (land.apply(review.preview())) {
      case Result.Err<Change<Preview>, List<ClaimProblem>>(var problems) ->
          refuse(sender, problems);
      case Result.Ok<Change<Preview>, List<ClaimProblem>>(var change) -> report(sender, change);
    }
  }

  private boolean clear(CommandSender sender, Preview preview) {
    if (!(preview.edit() instanceof StaffLandService.Edit.Add(var plan))) return true;
    var world = sender.getServer().getWorld(plan.center().world());
    if (world == null) {
      sender.sendMessage(Notices.error(TownsCopy.adminLandWorldUnavailable(plan.center().world())));
      return false;
    }
    if (!towns.land().policy().nether().equals(world.getName())) return true;
    return switch (PortalClearance.inspect(world, plan)) {
      case CLEAR -> true;
      case UNLOADED -> {
        sender.sendMessage(Notices.error(TownsCopy.expansionUnloaded()));
        yield false;
      }
      case PORTAL -> {
        sender.sendMessage(Notices.error(TownsCopy.expansionPortalScan()));
        yield false;
      }
    };
  }

  private void report(CommandSender sender, Change<Preview> change) {
    var actor = actorKey(sender);
    var plan = change.value();
    var selection = plan.selection();
    var action = operation(selection.operation());
    var _ =
        change
            .saved()
            .whenCompleteAsync(
                (ok, failure) -> {
                  if (failure != null) {
                    runtime.logger().error("Saving a staff land edit failed", failure);
                    sender.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                    return;
                  }
                  runtime
                      .logger()
                      .info(
                          "town-staff-land operation={} town={} townId={} by={} actor={} center={} radius={} override={} chunks={}",
                          action,
                          plan.name(),
                          plan.town(),
                          sender.getName(),
                          actor,
                          selection.square().center(),
                          selection.square().radius(),
                          selection.override(),
                          plan.edit().claims().stream().map(Claim::chunk).toList());
                  sender.sendMessage(
                      Notices.success(TownsCopy.adminLandSaved(action, plan.count(), plan.name())));
                },
                runtime.scheduler().mainThread());
  }

  private void refuse(CommandSender sender, List<ClaimProblem> problems) {
    problems.forEach(problem ->
        sender.sendMessage(Notices.error(Explanations.explain(problem, this::townName))));
  }

  private String townName(UUID id) {
    return towns.settling().state().town(id).map(Town::name).orElseGet(id::toString);
  }

  private Instant now() {
    return towns.settling().clocks().time().instant();
  }

  private static String operation(Operation operation) {
    return operation.name().toLowerCase(Locale.ROOT);
  }

  /** One pending confirmation per player; the console and RCON each have their own. */
  static String actorKey(CommandSender sender) {
    return sender instanceof Player player ? player.getUniqueId().toString() : sender.getName();
  }
}
