package com.shepherdjerred.thestorm.rwfbots.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.rwfbots.app.Governor;
import com.shepherdjerred.thestorm.rwfbots.app.LoadTelemetry;
import com.shepherdjerred.thestorm.rwfbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
import com.shepherdjerred.thestorm.rwfbots.domain.world.CombatantId;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginManager;

/**
 * {@code /rwfbots debug [bot]}: the governor level, think and staleness percentiles and every bot's
 * plan, or one bot's details; {@code /rwfbots debug slots}: each team's playbook slots and who
 * holds them, drawn for the sender with particles. For operators.
 */
public final class RwfBotsCommand {

  public static final String PERMISSION = "thestorm.rwfbots.admin";

  static final String LABEL = RwfbotsCopy.adminLabel();

  private static final int OK = Command.SINGLE_SUCCESS;

  private final Roster roster;
  private final ThinkLoop loop;
  private final Governor governor;
  private final BotTicker ticker;
  private final SlotOverlay overlay;
  private final BondRuntime bonds;
  private final Permission permission =
      new Permission(PERMISSION, RwfbotsCopy.adminPermissionDescription(), PermissionDefault.OP);

  /**
   * What the command reads and draws with.
   *
   * @param roster the bots
   * @param loop their think loop, whose board carries the team plans
   * @param governor the load governor
   * @param ticker the main-thread driver
   * @param overlay draws the slots for a viewer
   * @param bonds active bonding runtime diagnostics
   */
  record Parts(
      Roster roster,
      ThinkLoop loop,
      Governor governor,
      BotTicker ticker,
      SlotOverlay overlay,
      BondRuntime bonds) {}

  RwfBotsCommand(Parts parts) {
    this.roster = parts.roster();
    this.loop = parts.loop();
    this.governor = parts.governor();
    this.ticker = parts.ticker();
    this.overlay = parts.overlay();
    this.bonds = parts.bonds();
  }

  public void register(Commands commands) {
    commands.register(tree(), RwfbotsCopy.adminCommandDescription());
  }

  public void registerPermission(PluginManager manager) {
    manager.addPermission(permission);
  }

  public void unregisterPermission(PluginManager manager) {
    manager.removePermission(permission);
  }

  LiteralCommandNode<CommandSourceStack> tree() {
    return Commands.literal("rwfbots")
        .requires(source -> source.getSender().hasPermission(PERMISSION))
        .executes(ctx -> overview(ctx.getSource().getSender()))
        .then(
            Commands.literal("debug")
                .executes(ctx -> overview(ctx.getSource().getSender()))
                .then(Commands.literal("reset").executes(ctx -> reset(ctx.getSource().getSender())))
                .then(
                    Commands.literal("load")
                        .executes(ctx -> load(ctx.getSource().getSender()))
                        .then(
                            Commands.literal("reset")
                                .executes(ctx ->
                                    load(
                                        ctx.getSource().getSender(), ticker.drainLoadTelemetry()))))
                .then(Commands.literal("slots").executes(ctx -> slots(ctx.getSource().getSender())))
                .then(Commands.literal("bonds").executes(ctx -> bonds(ctx.getSource().getSender())))
                .then(
                    Commands.literal("learning")
                        .executes(ctx -> learning(ctx.getSource().getSender())))
                .then(
                    Commands.argument("bot", StringArgumentType.word())
                        .suggests((ctx, builder) -> {
                          roster.live().forEach(bot -> builder.suggest(bot.name()));
                          return builder.buildFuture();
                        })
                        .executes(ctx ->
                            bot(
                                ctx.getSource().getSender(),
                                StringArgumentType.getString(ctx, "bot")))))
        .build();
  }

  private int overview(Audience to) {
    var stats = loop.stats();
    info(
        to,
        RwfbotsCopy.adminOverviewGovernor(
            governor.level(),
            fmt2(stats.percentileMillis(0.95)),
            fmt2(stats.lastMillis()),
            stats.count(),
            fmt1(ticker.stalenessP95()),
            fmt2(ticker.sectionP95Millis()),
            ticker.tick()));
    var board = loop.board();
    load(to);
    var ages =
        board.perceptions().values().stream()
            .mapToLong(age -> age.at(ticker.tick()))
            .sorted()
            .toArray();
    var p95 = ages.length == 0 ? 0 : ages[(int) Math.ceil(ages.length * 0.95) - 1];
    var maximum = ages.length == 0 ? 0 : ages[ages.length - 1];
    info(
        to,
        RwfbotsCopy.adminOverviewPerception(
            p95,
            maximum,
            board.perceptions().values().stream().filter(age -> age.pending()).count(),
            ages.length));
    info(
        to,
        RwfbotsCopy.adminOverviewBoard(
            board.tick(),
            board.thoughts().size(),
            board.perceived(),
            board.thought(),
            board.deferred()));
    var bots = roster.live();
    if (bots.isEmpty()) {
      info(to, RwfbotsCopy.adminOverviewNoBots());
      return OK;
    }
    for (var bot : bots) {
      info(to, line(bot));
    }
    return OK;
  }

  private int load(Audience to) {
    return load(to, ticker.loadTelemetry());
  }

  private int load(Audience to, LoadTelemetry.Sample measured) {
    info(
        to,
        RwfbotsCopy.adminLoadSample(
            measured.observations(),
            measured.ageP95(),
            measured.ageMax(),
            measured.pendingMax(),
            measured.lagP95(),
            measured.governorMax(),
            measured.overruns(),
            fmt2(loop.stats().maximumMillis()),
            measured.heapPeak(),
            measured.heapLimit()));
    return OK;
  }

  private int reset(Audience to) {
    ticker.resetLoadTelemetry();
    info(to, RwfbotsCopy.adminLoadReset());
    return OK;
  }

  private int bonds(Audience to) {
    for (var line : bonds.debugLines()) {
      info(to, line);
    }
    return OK;
  }

  private int learning(Audience to) {
    var metrics = ticker.learningMetrics();
    info(
        to,
        RwfbotsCopy.adminLearningSummary(
            metrics.state(),
            metrics.applied(),
            metrics.unavailable(),
            metrics.ineligible(),
            metrics.pendingTicks(),
            metrics.gateUnavailable(),
            metrics.modelRejected()));
    metrics
        .inference()
        .ifPresent(inference ->
            info(
                to,
                RwfbotsCopy.adminLearningInference(
                    inference.submitted(),
                    inference.skipped(),
                    inference.rejected(),
                    inference.deadlineMet(),
                    inference.deadlineMissed(),
                    inference.expired(),
                    inference.contextDrops(),
                    inference.resets(),
                    inference.maximumBatch())));
    return OK;
  }

  /** Each team's strategy slots and holders; a player sender also sees them drawn. */
  private int slots(CommandSender sender) {
    var plans = loop.board().plans();
    if (plans.isEmpty()) {
      info(sender, RwfbotsCopy.adminSlotsEmpty());
      return OK;
    }
    var names = new HashMap<CombatantId, String>();
    for (var bot : roster.live()) {
      bot.profile().ifPresent(profile -> names.put(profile.id(), bot.name()));
    }
    plans.entrySet().stream()
        .sorted(Map.Entry.comparingByKey((a, b) -> a.value().compareTo(b.value())))
        .forEach(entry -> {
          var plan = entry.getValue();
          info(
              sender,
              RwfbotsCopy.adminSlotsTeam(
                  entry.getKey().value(),
                  plan.strategy().map(Object::toString).orElse("-"),
                  plan.objective()
                      .map(Object::toString)
                      .orElseGet(RwfbotsCopy::adminSlotsObjectiveNone),
                  plan.lanes().size(),
                  fmt2(plan.push()),
                  plan.dealtTick()));
          plan.assignment().entrySet().stream()
              .sorted(Map.Entry.comparingByValue())
              .forEach(held -> {
                var slot = plan.slot(held.getValue()).orElseThrow();
                info(
                    sender,
                    RwfbotsCopy.adminSlotsHolder(
                        names.getOrDefault(held.getKey(), held.getKey().toString()),
                        slot.key(),
                        slot.role().name().toLowerCase(Locale.ROOT),
                        fmt0(slot.pos().x()),
                        fmt0(slot.pos().y()),
                        fmt0(slot.pos().z()),
                        slot.lane()));
              });
        });
    if (sender instanceof Player player) {
      overlay.show(player);
      info(sender, RwfbotsCopy.adminSlotsDrawing());
    }
    return OK;
  }

  private int bot(Audience to, String name) {
    var found = roster.live().stream().filter(bot -> bot.name().equalsIgnoreCase(name)).findFirst();
    if (found.isEmpty()) {
      to.sendMessage(HouseStyle.error(LABEL, Component.text(RwfbotsCopy.adminBotNotFound(name))));
      return 0;
    }
    var bot = found.orElseThrow();
    info(to, line(bot));
    var profile = bot.profile();
    if (profile.isEmpty()) {
      info(to, RwfbotsCopy.adminBotNotInMatch());
      return OK;
    }
    var id = profile.orElseThrow().id();
    var thought = loop.board().of(id);
    info(
        to,
        RwfbotsCopy.adminBotLevers(
            loop.epoch(id),
            fmt0(profile.orElseThrow().levers().reactionMs()),
            fmt2(profile.orElseThrow().levers().aimErrorDeg()),
            fmt1(profile.orElseThrow().levers().cps()),
            fmt0(profile.orElseThrow().levers().awarenessRadius())));
    info(
        to,
        thought
            .map(t ->
                RwfbotsCopy.adminBotDecision(
                    t.decision().snapshotTick(),
                    t.lifeEpoch(),
                    t.decision().option(),
                    t.decision().target().map(Object::toString).orElse("-"),
                    t.decision().waypoints().size(),
                    t.decision().bomb().map(Object::toString).orElse("-"),
                    t.percept().visible().size()))
            .orElseGet(RwfbotsCopy::adminBotNoThought));
    info(
        to,
        RwfbotsCopy.adminBotRefusals(
            bot.refusals(), bot.lastRefusal().map(RwfbotsCopy::adminBotRefusalLast).orElse("")));
    info(
        to,
        RwfbotsCopy.adminBotMovementRecoveries(
            bot.movementRecoveries(),
            bot.lastMovementProblem()
                .map(reason ->
                    RwfbotsCopy.adminBotMovementProblemLast(reason, bot.lastMovementProblemTick()))
                .orElse("")));
    return OK;
  }

  private static String line(BotBody bot) {
    var kit = bot.drafted().kit().name().toLowerCase(Locale.ROOT);
    var team = bot.profile().map(p -> p.team().value()).orElse("-");
    return RwfbotsCopy.adminBotLine(
        bot.name(),
        team,
        kit,
        bot.planLabel(),
        bot.decisionAge(),
        fmt2(bot.drafted().personality().skill()),
        new java.util.TreeMap<>(bot.movementProblemsThisLife()),
        bot.lastStuck()
            .map(state -> RwfbotsCopy.adminBotLastStuck(bot.lastStuckTick(), state))
            .orElse(""));
  }

  private static String fmt0(double value) {
    return String.format(Locale.ROOT, "%.0f", value);
  }

  private static String fmt1(double value) {
    return String.format(Locale.ROOT, "%.1f", value);
  }

  private static String fmt2(double value) {
    return String.format(Locale.ROOT, "%.2f", value);
  }

  private static void info(Audience to, String text) {
    to.sendMessage(HouseStyle.info(LABEL, Component.text(text)));
  }

  /** For tests: the overview a sender would read, as plain lines. */
  static Optional<String> describe(Roster roster, String name) {
    return roster.live().stream()
        .filter(bot -> bot.name().equalsIgnoreCase(name))
        .findFirst()
        .map(RwfBotsCommand::line);
  }
}
