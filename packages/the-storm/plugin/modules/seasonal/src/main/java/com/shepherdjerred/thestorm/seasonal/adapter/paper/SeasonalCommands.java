package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.EventCopy;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import com.shepherdjerred.thestorm.seasonal.domain.Signal;
import io.papermc.paper.command.brigadier.Commands;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.bukkit.Material;
import org.bukkit.command.CommandSender;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * {@code /seasonal}: running and upcoming events with the player's progress, {@code /seasonal top
 * <activity>}, {@code /seasonal deliver}, and the console-only {@code /seasonal broadcast <event>
 * <reminder|start|lastDay>} the seasonal calendar workflow sends over RCON.
 */
final class SeasonalCommands {

  private static final String LABEL = "Seasonal";
  private static final int UPCOMING = 3;
  private static final int LEADERS = 10;

  record Hooks(
      Runnable refresh, Supplier<String> reconcileFountain, Supplier<String> reconcileWorld) {}

  private final SeasonalRuntime runtime;
  private final Contributions contributions;
  private final Hooks hooks;

  SeasonalCommands(SeasonalRuntime runtime, Contributions contributions, Hooks hooks) {
    this.runtime = runtime;
    this.contributions = contributions;
    this.hooks = hooks;
  }

  SeasonalCommands(
      SeasonalRuntime runtime,
      Contributions contributions,
      Runnable refresh,
      Supplier<String> reconcileFountain) {
    this(
        runtime,
        contributions,
        new Hooks(refresh, reconcileFountain, () -> "SEASONAL_WORLD UNCHANGED"));
  }

  void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal("seasonal")
            .executes(ctx -> overview(ctx.getSource().getSender()))
            .then(Commands.literal("doors").executes(ctx -> doors(ctx.getSource().getSender())))
            .then(
                Commands.literal("top")
                    .then(
                        Commands.argument("activity", word())
                            .suggests((ignored, builder) -> {
                              runtime.running().stream()
                                  .flatMap(running -> running.event().activities().stream())
                                  .map(Activity::id)
                                  .distinct()
                                  .forEach(builder::suggest);
                              return builder.buildFuture();
                            })
                            .executes(ctx ->
                                top(ctx.getSource().getSender(), getString(ctx, "activity")))))
            .then(Commands.literal("deliver").executes(ctx -> deliver(ctx.getSource().getSender())))
            .then(
                Commands.literal("reconcile-fountain")
                    .requires(source -> console(source.getSender()))
                    .executes(ctx -> {
                      if (runtime.live().live()) {
                        hooks.refresh().run();
                      }
                      ctx.getSource().getSender().sendMessage(hooks.reconcileFountain().get());
                      return Command.SINGLE_SUCCESS;
                    }))
            .then(
                Commands.literal("reconcile-world")
                    .requires(source -> console(source.getSender()))
                    .executes(ctx -> {
                      if (runtime.live().live()) {
                        hooks.refresh().run();
                      }
                      ctx.getSource().getSender().sendMessage(hooks.reconcileWorld().get());
                      return Command.SINGLE_SUCCESS;
                    }))
            .then(
                Commands.literal("broadcast")
                    .requires(source -> console(source.getSender()))
                    .then(
                        Commands.argument("event", word())
                            .suggests((ignored, builder) -> {
                              runtime
                                  .config()
                                  .events()
                                  .forEach(event -> builder.suggest(event.id()));
                              return builder.buildFuture();
                            })
                            .then(
                                Commands.argument("moment", word())
                                    .suggests((ignored, builder) -> {
                                      for (var moment : EventCopy.Moment.values()) {
                                        builder.suggest(moment.key());
                                      }
                                      return builder.buildFuture();
                                    })
                                    .executes(ctx ->
                                        broadcast(
                                            ctx.getSource().getSender(),
                                            getString(ctx, "event"),
                                            getString(ctx, "moment"))))))
            .build());
  }

  private static boolean console(CommandSender sender) {
    return sender instanceof ConsoleCommandSender || sender instanceof RemoteConsoleCommandSender;
  }

  int overview(CommandSender sender) {
    if (!runtime.live().live()) {
      SeasonalText.info(sender, LABEL, SeasonalCopy.commandPaused());
      return Command.SINGLE_SUCCESS;
    }
    var running = runtime.running();
    if (sender instanceof Player player) {
      runtime
          .analytics()
          .interaction(player.getUniqueId(), ProductAnalytics.Action.SEASONAL_OVERVIEW_OPENED);
    }
    if (running.isEmpty()) {
      var grace = runtime.config().inGracePeriodOn(runtime.today());
      if (grace.isEmpty()) {
        SeasonalText.info(sender, LABEL, SeasonalCopy.commandNoneRunning());
      } else {
        for (var ended : grace) {
          var lastShopDay = ended.occurrence().last().plusDays(ended.event().shopGraceDays());
          SeasonalText.info(
              sender,
              ended.event().title(),
              SeasonalCopy.graceShopOpen(ended.event().title(), SeasonalText.day(lastShopDay)));
        }
      }
      upcoming(sender);
      return Command.SINGLE_SUCCESS;
    }
    if (!(sender instanceof Player player)) {
      // The console (and RCON) reads replies synchronously, so it gets the overview at once.
      show(sender, running, running.stream().map(event -> List.<String>of()).toList());
      return Command.SINGLE_SUCCESS;
    }
    var all = CompletableFuture.<List<List<String>>>completedFuture(List.of());
    for (var event : running) {
      all = all.thenCombine(progress(player, event), SeasonalCommands::append);
    }
    var _ =
        all.whenCompleteAsync(
            (lines, failure) -> {
              if (failure != null) {
                runtime.logger().error("Seasonal progress could not be loaded", failure);
                SeasonalText.error(sender, LABEL, SeasonalCopy.commandUnavailable());
                return;
              }
              show(sender, running, lines);
            },
            runtime.scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  /** Each running event with its progress lines, then what is coming up. */
  private void show(
      CommandSender sender, List<SeasonalConfig.Running> running, List<List<String>> lines) {
    for (var index = 0; index < running.size(); index++) {
      var event = running.get(index);
      var title = event.event().title();
      SeasonalText.success(
          sender,
          title,
          SeasonalCopy.commandRunning(title, SeasonalText.day(event.occurrence().last())));
      sender.sendMessage(SeasonalText.mini(event.event().copy().tagline()));
      lines.get(index).forEach(line -> SeasonalText.info(sender, title, line));
    }
    upcoming(sender);
  }

  private void upcoming(CommandSender sender) {
    var next = runtime.calendar().upcoming(runtime.today(), UPCOMING);
    if (next.isEmpty()) {
      return;
    }
    SeasonalText.info(sender, LABEL, SeasonalCopy.commandComingUp());
    for (var event : next) {
      SeasonalText.info(
          sender,
          LABEL,
          SeasonalCopy.commandUpcoming(
              event.event().title(),
              SeasonalText.day(event.occurrence().first()),
              SeasonalText.day(event.occurrence().last())));
    }
  }

  /** The player's progress lines for one running event; none for the console. */
  private CompletableFuture<List<String>> progress(Player player, SeasonalConfig.Running running) {
    var today = runtime.today();
    var lines = CompletableFuture.<List<String>>completedFuture(List.of());
    for (var activity : running.event().activities()) {
      var ref = ActivityRef.of(running.occurrence(), activity);
      var line =
          runtime
              .store()
              .progress(player.getUniqueId(), ref)
              .thenApply(progress -> line(activity, running, progress, today));
      lines = lines.thenCombine(line, SeasonalCommands::append);
    }
    return lines;
  }

  private static <T> List<T> append(List<T> list, T item) {
    var next = new ArrayList<T>(list);
    next.add(item);
    return List.copyOf(next);
  }

  private static String line(
      Activity activity,
      SeasonalConfig.Running running,
      SeasonalStore.Progress progress,
      LocalDate today) {
    var name = activity.name();
    return switch (activity) {
      case Activity.Doors doors -> {
        var visited =
            progress
                .doors()
                .getOrDefault(DoorRules.period(doors.schedule(), today), Set.of())
                .size();
        yield switch (doors.schedule()) {
          case DoorSchedule.Daily(var limit) ->
              SeasonalCopy.commandDoorsDaily(name, visited, limit);
          case DoorSchedule.Advent() ->
              SeasonalCopy.commandDoorsAdvent(
                  name,
                  visited,
                  Math.min(running.occurrence().dayIndex(today) + 1, doors.doors().size()),
                  doors.doors().size());
        };
      }
      case Activity.Hunt hunt ->
          SeasonalCopy.commandHunt(name, progress.finds(), hunt.items().size());
      case Activity.Goal goal ->
          SeasonalCopy.commandGoal(
              name,
              SeasonalText.number(progress.total()),
              SeasonalText.number(goal.target()),
              SeasonalText.number(progress.tally()),
              goal.howTo());
      case Activity.Contest _ ->
          progress.rank() > 0
              ? SeasonalCopy.commandContestRanked(
                  name, SeasonalText.number(progress.tally()), progress.rank())
              : SeasonalCopy.commandContestUnranked(name);
      case Activity.Drops _ -> SeasonalCopy.commandDrops(name);
      case Activity.XpBoost boost ->
          boost.appliesOn(today)
              ? SeasonalCopy.commandBoost(name, Double.toString(boost.factor()))
              : SeasonalCopy.commandBoostWeekend(name);
      case Activity.Quests _ -> SeasonalCopy.commandQuests(name);
      case Activity.Npc _ -> name;
      case Activity.Shop shop -> SeasonalCopy.commandShop(name, shop.catalog());
    };
  }

  int doors(CommandSender sender) {
    if (!runtime.live().live()) {
      SeasonalText.info(sender, LABEL, SeasonalCopy.commandPaused());
      return Command.SINGLE_SUCCESS;
    }
    var activeDoors = runtime.active(Activity.Doors.class);
    if (activeDoors.isEmpty()) {
      SeasonalText.info(sender, LABEL, SeasonalCopy.doorNoneActive());
      return Command.SINGLE_SUCCESS;
    }
    var today = runtime.today();
    if (!(sender instanceof Player player)) {
      for (var active : activeDoors) {
        SeasonalDoorsView.show(sender, active, Set.of(), today);
      }
      return Command.SINGLE_SUCCESS;
    }
    runtime
        .analytics()
        .interaction(player.getUniqueId(), ProductAnalytics.Action.SEASONAL_DOORS_OPENED);
    for (var active : activeDoors) {
      var period = DoorRules.period(active.activity().schedule(), today);
      var _ =
          runtime
              .store()
              .visitedDoors(player.getUniqueId(), active.ref(), period)
              .whenCompleteAsync(
                  (visited, failure) -> {
                    if (failure != null) {
                      runtime.logger().error("Seasonal door progress could not be loaded", failure);
                      SeasonalText.error(sender, LABEL, SeasonalCopy.commandUnavailable());
                      return;
                    }
                    if (player.isOnline()) {
                      SeasonalDoorsView.show(player, active, visited, today);
                    }
                  },
                  runtime.scheduler().mainThread());
    }
    return Command.SINGLE_SUCCESS;
  }

  int top(CommandSender sender, String activityId) {
    if (!runtime.live().live()) {
      SeasonalText.info(sender, LABEL, SeasonalCopy.commandPaused());
      return Command.SINGLE_SUCCESS;
    }
    if (sender instanceof Player player) {
      runtime
          .analytics()
          .interaction(player.getUniqueId(), ProductAnalytics.Action.SEASONAL_TOP_OPENED);
    }
    var found =
        runtime.running().stream()
            .flatMap(running ->
                running
                    .event()
                    .activity(activityId)
                    .map(activity -> new Found(running, activity))
                    .stream())
            .findFirst();
    if (found.isEmpty()) {
      SeasonalText.error(sender, LABEL, SeasonalCopy.commandUnknownActivity(activityId));
      return Command.SINGLE_SUCCESS;
    }
    var activity = found.orElseThrow().activity();
    var board =
        switch (activity) {
          case Activity.Hunt _ -> Optional.of(SeasonalStore.Board.FINDS);
          case Activity.Goal _, Activity.Contest _ -> Optional.of(SeasonalStore.Board.TALLY);
          case Activity.Doors _, Activity.Drops _, Activity.XpBoost _, Activity.Content _ ->
              Optional.<SeasonalStore.Board>empty();
        };
    if (board.isEmpty()) {
      SeasonalText.info(sender, LABEL, SeasonalCopy.commandNoBoard(activity.name()));
      return Command.SINGLE_SUCCESS;
    }
    var title = found.orElseThrow().running().event().title();
    var ref = ActivityRef.of(found.orElseThrow().running().occurrence(), activity);
    var _ =
        runtime
            .store()
            .leaders(ref, board.orElseThrow(), LEADERS)
            .whenCompleteAsync(
                (leaders, failure) -> {
                  if (failure != null) {
                    runtime.logger().error("Seasonal leaderboard could not be loaded", failure);
                    return;
                  }
                  SeasonalText.success(
                      sender, title, SeasonalCopy.commandTopHeader(activity.name()));
                  if (leaders.isEmpty()) {
                    SeasonalText.info(sender, title, SeasonalCopy.commandTopEmpty());
                  }
                  var server = runtime.plugin().getServer();
                  for (var index = 0; index < leaders.size(); index++) {
                    var leader = leaders.get(index);
                    var name = server.getOfflinePlayer(leader.player()).getName();
                    SeasonalText.info(
                        sender,
                        title,
                        SeasonalCopy.commandTopLine(
                            index + 1,
                            name == null ? leader.player().toString() : name,
                            SeasonalText.number(leader.value())));
                  }
                },
                runtime.scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  private record Found(SeasonalConfig.Running running, Activity activity) {}

  int deliver(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      SeasonalText.error(sender, LABEL, SeasonalCopy.commandPlayersOnly());
      return Command.SINGLE_SUCCESS;
    }
    if (!runtime.live().live()) {
      SeasonalText.info(sender, LABEL, SeasonalCopy.commandPaused());
      return Command.SINGLE_SUCCESS;
    }
    if (!runtime.eligible(player)) {
      SeasonalText.error(player, LABEL, SeasonalCopy.deliverSurvivalOnly());
      return Command.SINGLE_SUCCESS;
    }
    var held = player.getInventory().getItemInMainHand();
    var material = held.getType();
    var targets =
        material == Material.AIR || CustomItems.isCustom(held)
            ? List.<SeasonalRuntime.Active<? extends Activity>>of()
            : contributions.deliverableTo(material.name());
    if (targets.isEmpty()) {
      SeasonalText.error(player, LABEL, SeasonalCopy.deliverNothing());
      return Command.SINGLE_SUCCESS;
    }
    var amount = held.getAmount();
    player.getInventory().setItemInMainHand(ItemStack.empty());
    contributions.record(player.getUniqueId(), new Signal.Delivered(material.name(), amount));
    var target = targets.getFirst();
    SeasonalText.success(
        player,
        target.title(),
        SeasonalCopy.deliverDelivered(
            amount, SeasonalText.named(material.name()), target.activity().name()));
    return Command.SINGLE_SUCCESS;
  }

  int broadcast(CommandSender sender, String eventId, String momentKey) {
    if (!console(sender)) {
      SeasonalText.error(sender, LABEL, SeasonalCopy.commandConsoleOnly());
      return Command.SINGLE_SUCCESS;
    }
    var event = runtime.config().event(eventId);
    if (event.isEmpty()) {
      SeasonalText.error(sender, LABEL, SeasonalCopy.commandUnknownEvent(eventId));
      return Command.SINGLE_SUCCESS;
    }
    EventCopy.Moment moment;
    try {
      moment = EventCopy.Moment.fromKey(momentKey);
    } catch (IllegalArgumentException unknown) {
      SeasonalText.error(sender, LABEL, SeasonalCopy.commandUnknownMoment(momentKey));
      return Command.SINGLE_SUCCESS;
    }
    if (!runtime.live().live()) {
      if (sender instanceof RemoteConsoleCommandSender) {
        sender.sendMessage("SEASONAL_BROADCAST PAUSED " + eventId + " " + moment.key());
      } else {
        SeasonalText.info(sender, LABEL, SeasonalCopy.commandPaused());
      }
      return Command.SINGLE_SUCCESS;
    }
    hooks.refresh().run();
    var title = event.map(SeasonEvent::title).orElseThrow();
    runtime
        .plugin()
        .getServer()
        .broadcast(
            HouseStyle.info(
                title, SeasonalText.mini(event.orElseThrow().copy().broadcast().text(moment))));
    if (sender instanceof RemoteConsoleCommandSender) {
      sender.sendMessage("SEASONAL_BROADCAST SENT " + eventId + " " + moment.key());
    } else {
      SeasonalText.success(sender, LABEL, SeasonalCopy.commandBroadcastSent(moment.key(), title));
    }
    return Command.SINGLE_SUCCESS;
  }
}
