package com.shepherdjerred.thestorm.creative.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.creative.adapter.worldedit.PlotSchematics;
import com.shepherdjerred.thestorm.creative.domain.ClaimRules;
import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import com.shepherdjerred.thestorm.creative.domain.PlotGrid;
import com.shepherdjerred.thestorm.creative.domain.PlotId;
import com.shepherdjerred.thestorm.creative.domain.PlotSurface;
import com.shepherdjerred.thestorm.creative.domain.PlotTemplate;
import com.shepherdjerred.thestorm.creative.domain.PlotView;
import com.shepherdjerred.thestorm.creative.domain.StoredClaim;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import org.bukkit.World;
import org.bukkit.command.CommandSender;

/**
 * Console-safe staff commands. Unclaim releases a plot by id and redraws its marker. Clear writes
 * the empty spawn footprint first, then does that release. Move copies one unmerged footprint onto
 * an empty cell and leaves the spawn footprint behind. Reserve marks an unclaimed plot as
 * staff-held under a name, for a build staff bring in from another world.
 */
final class CreativeAdminCommands {

  private static final String LABEL = CreativeCopy.label();

  @FunctionalInterface
  interface Save {
    void persist(CommandSender sender, StoredClaim claim, String message);
  }

  @FunctionalInterface
  interface Transfer {
    void save(CommandSender sender, List<StoredClaim> claims, String message, Runnable undo);
  }

  @FunctionalInterface
  interface Removal {
    void remove(CommandSender sender, PlotId id, String message);
  }

  record Hooks(
      PlotGrid grid,
      World world,
      PlotTemplate empty,
      PlotSchematics.Columns columns,
      BooleanSupplier ready,
      Predicate<PlotId> inside,
      Predicate<PlotId> linked,
      Function<PlotId, PlotView> view,
      Predicate<PlotId> catalog,
      Save save,
      Transfer transfer,
      Removal remove) {}

  private final Hooks hooks;

  CreativeAdminCommands(Hooks hooks) {
    this.hooks = hooks;
  }

  /** Adds the subcommands the console may run. */
  void addTo(
      LiteralArgumentBuilder<CommandSourceStack> admin,
      SuggestionProvider<CommandSourceStack> plots) {
    admin
        .then(
            literal("unclaim")
                .then(argument("plot", greedyString()).suggests(plots).executes(this::unclaim)))
        .then(
            literal("clear")
                .then(
                    literal("confirm")
                        .then(
                            argument("plot", greedyString())
                                .suggests(plots)
                                .executes(this::clearConfirmed)))
                .then(argument("plot", greedyString()).suggests(plots).executes(this::clearHint)))
        .then(literal("move").then(argument("plots", greedyString()).executes(this::move)))
        .then(
            literal("reserve")
                .then(argument("plot and name", greedyString()).executes(this::reserve)));
  }

  private int unclaim(CommandContext<CommandSourceStack> context) {
    var sender = sender(context);
    var id = claimed(sender, text(context, "plot"));
    if (id.isPresent()) {
      release(sender, id.orElseThrow(), CreativeCopy.adminReleased(id.orElseThrow().text()));
    }
    return Command.SINGLE_SUCCESS;
  }

  private int clearHint(CommandContext<CommandSourceStack> context) {
    var sender = sender(context);
    var id = plot(sender, text(context, "plot"));
    if (id.isPresent()) {
      error(sender, CreativeCopy.adminClearHint(id.orElseThrow().text()));
    }
    return Command.SINGLE_SUCCESS;
  }

  private int clearConfirmed(CommandContext<CommandSourceStack> context) {
    var sender = sender(context);
    var id = claimed(sender, text(context, "plot"));
    if (id.isEmpty()) {
      return Command.SINGLE_SUCCESS;
    }
    var plot = id.orElseThrow();
    EmptyPlot.write(hooks.world(), hooks.empty(), hooks.grid().bounds(plot));
    release(sender, plot, CreativeCopy.adminClearedAndReleased(plot.text()));
    return Command.SINGLE_SUCCESS;
  }

  private int move(CommandContext<CommandSourceStack> context) {
    var sender = sender(context);
    var parts = text(context, "plots").split(" ", -1);
    if (parts.length != 2) {
      error(sender, CreativeCopy.adminMoveUsage());
      return Command.SINGLE_SUCCESS;
    }
    var from = claimed(sender, parts[0]);
    if (from.isEmpty()) {
      return Command.SINGLE_SUCCESS;
    }
    var source = from.orElseThrow();
    var to = plot(sender, parts[1]);
    if (to.isEmpty()) {
      return Command.SINGLE_SUCCESS;
    }
    var destination = to.orElseThrow();
    if (!movable(sender, source, destination)) {
      return Command.SINGLE_SUCCESS;
    }
    var sourceSpan = span(source);
    var destinationSpan = span(destination);
    var sourceBytes = hooks.columns().copy(sourceSpan);
    var destinationBytes = hooks.columns().copy(destinationSpan);
    var problem = hooks.columns().paste(destinationSpan, sourceBytes);
    if (problem.isPresent()) {
      error(sender, CreativeCopy.errorCopyFailed());
      return Command.SINGLE_SUCCESS;
    }
    try {
      EmptyPlot.write(hooks.world(), hooks.empty(), hooks.grid().bounds(source));
    } catch (RuntimeException failure) {
      restore(destinationSpan, destinationBytes, sourceSpan, sourceBytes);
      error(sender, CreativeCopy.errorCopyFailed());
      return Command.SINGLE_SUCCESS;
    }
    hooks
        .transfer()
        .save(
            sender,
            List.of(carried(hooks.view().apply(source), destination), released(source)),
            CreativeCopy.adminMoved(source.text(), destination.text()),
            () -> restore(destinationSpan, destinationBytes, sourceSpan, sourceBytes));
    return Command.SINGLE_SUCCESS;
  }

  private int reserve(CommandContext<CommandSourceStack> context) {
    var sender = sender(context);
    var parts = text(context, "plot and name").split(" ", 2);
    if (parts.length != 2 || !ClaimRules.textFits(parts[1], CreativePlots.NAME_LIMIT)) {
      error(sender, CreativeCopy.adminReserveUsage(CreativePlots.NAME_LIMIT));
      return Command.SINGLE_SUCCESS;
    }
    var id = plot(sender, parts[0]);
    if (id.isEmpty() || !open(sender, id.orElseThrow())) {
      return Command.SINGLE_SUCCESS;
    }
    var plot = id.orElseThrow();
    if (hooks.view().apply(plot).marked()) {
      error(sender, CreativeCopy.adminAlreadyClaimed());
      return Command.SINGLE_SUCCESS;
    }
    hooks
        .save()
        .persist(
            sender, reserved(plot, parts[1]), CreativeCopy.adminReserved(plot.text(), parts[1]));
    return Command.SINGLE_SUCCESS;
  }

  private static StoredClaim reserved(PlotId id, String name) {
    return new StoredClaim(
        id,
        Optional.empty(),
        false,
        false,
        name,
        "",
        Map.of(),
        Set.of(),
        PlotSurface.DEFAULT,
        Optional.empty(),
        true,
        true);
  }

  private PlotSchematics.Span span(PlotId id) {
    return new PlotSchematics.Span(
        hooks.world(),
        hooks.grid().bounds(id),
        hooks.world().getMinHeight(),
        hooks.world().getMaxHeight() - 1);
  }

  private void restore(
      PlotSchematics.Span destination,
      byte[] destinationBytes,
      PlotSchematics.Span source,
      byte[] sourceBytes) {
    EmptyPlot.removeResidents(hooks.world(), destination.bounds());
    EmptyPlot.removeResidents(hooks.world(), source.bounds());
    var destinationProblem = hooks.columns().paste(destination, destinationBytes);
    var sourceProblem = hooks.columns().paste(source, sourceBytes);
    if (destinationProblem.isPresent() || sourceProblem.isPresent()) {
      throw new IllegalStateException("creative move could not restore both plots");
    }
  }

  private boolean movable(CommandSender sender, PlotId source, PlotId destination) {
    if (source.equals(destination)) {
      error(sender, CreativeCopy.adminSamePlot());
      return false;
    }
    if (!hooks.inside().test(destination)) {
      error(sender, CreativeCopy.errorOutsideBorder());
      return false;
    }
    if (hooks.view().apply(destination).marked()) {
      error(sender, CreativeCopy.adminAlreadyClaimed());
      return false;
    }
    return true;
  }

  private Optional<PlotId> claimed(CommandSender sender, String text) {
    var id = plot(sender, text);
    if (id.isEmpty()) {
      return Optional.empty();
    }
    var plot = id.orElseThrow();
    if (!open(sender, plot)) {
      return Optional.empty();
    }
    if (!hooks.view().apply(plot).marked()) {
      error(sender, CreativeCopy.errorPlotNotClaimed());
      return Optional.empty();
    }
    return Optional.of(plot);
  }

  private Optional<PlotId> plot(CommandSender sender, String text) {
    if (!ready(sender)) {
      return Optional.empty();
    }
    var id = PlotId.parse(text);
    if (id.isEmpty()) {
      error(sender, CreativeCopy.errorInvalidPlotId());
    }
    return id;
  }

  private boolean ready(CommandSender sender) {
    if (hooks.ready().getAsBoolean()) {
      return true;
    }
    error(sender, CreativeCopy.errorLoading());
    return false;
  }

  private boolean open(CommandSender sender, PlotId id) {
    if (hooks.linked().test(id)) {
      error(sender, CreativeCopy.adminUnlinkBeforeChange());
      return false;
    }
    if (!hooks.inside().test(id)) {
      error(sender, CreativeCopy.errorOutsideBorder());
      return false;
    }
    return true;
  }

  private void release(CommandSender sender, PlotId id, String ok) {
    if (hooks.catalog().test(id)) {
      hooks.save().persist(sender, released(id), ok);
      return;
    }
    hooks.remove().remove(sender, id, ok);
  }

  private static StoredClaim released(PlotId id) {
    return new StoredClaim(
        id,
        Optional.empty(),
        true,
        false,
        "",
        "",
        Map.of(),
        Set.of(),
        PlotSurface.DEFAULT,
        Optional.empty(),
        false,
        true);
  }

  private static StoredClaim carried(PlotView view, PlotId to) {
    var staff = view.staffHeld();
    return new StoredClaim(
        to,
        staff ? Optional.empty() : view.owner(),
        false,
        !staff && view.countsTowardCap(),
        view.name(),
        view.description(),
        view.access(),
        view.flags(),
        view.surface(),
        Optional.empty(),
        staff,
        view.friendsTrusted());
  }

  private static CommandSender sender(CommandContext<CommandSourceStack> context) {
    return context.getSource().getSender();
  }

  private static String text(CommandContext<CommandSourceStack> context, String name) {
    return getString(context, name);
  }

  private static void error(CommandSender sender, String text) {
    sender.sendMessage(HouseStyle.error(LABEL, Component.text(text)));
  }
}
