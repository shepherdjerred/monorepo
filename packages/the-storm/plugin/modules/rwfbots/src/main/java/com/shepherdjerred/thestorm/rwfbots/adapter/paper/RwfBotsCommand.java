package com.shepherdjerred.thestorm.rwfbots.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.rwfbots.app.Governor;
import com.shepherdjerred.thestorm.rwfbots.app.LoadTelemetry;
import com.shepherdjerred.thestorm.rwfbots.app.ThinkLoop;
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

  static final String LABEL = "RWFBOTS";

  private static final int OK = Command.SINGLE_SUCCESS;

  private final Roster roster;
  private final ThinkLoop loop;
  private final Governor governor;
  private final BotTicker ticker;
  private final SlotOverlay overlay;
  private final BondRuntime bonds;
  private final Permission permission =
      new Permission(PERMISSION, "Inspect the Search and Destroy bots", PermissionDefault.OP);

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

  public void register(CommandRegistrar commands) {
    commands.register(tree());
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
        String.format(
            Locale.ROOT,
            "governor level %d; think p95 %.2f ms (last %.2f ms, %d jobs); staleness p95 %.1f"
                + " ticks; bot sections p95 %.2f ms; tick %d",
            governor.level(),
            stats.percentileMillis(0.95),
            stats.lastMillis(),
            stats.count(),
            ticker.stalenessP95(),
            ticker.sectionP95Millis(),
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
        String.format(
            Locale.ROOT,
            "perception age p95 %d ticks; max %d ticks; pending %d; living %d",
            p95,
            maximum,
            board.perceptions().values().stream().filter(age -> age.pending()).count(),
            ages.length));
    info(
        to,
        String.format(
            Locale.ROOT,
            "board tick %d: %d thoughts, %d perceived, %d thought, %d deferred",
            board.tick(),
            board.thoughts().size(),
            board.perceived(),
            board.thought(),
            board.deferred()));
    var bots = roster.live();
    if (bots.isEmpty()) {
      info(to, "no bots in the match");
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
        String.format(
            Locale.ROOT,
            "load observations %d; age p95 %d; age max %d; pending max %d; lag p95 %d; governor max %d; overruns %d; think max %.2f ms; heap peak %d bytes; heap limit %d bytes",
            measured.observations(),
            measured.ageP95(),
            measured.ageMax(),
            measured.pendingMax(),
            measured.lagP95(),
            measured.governorMax(),
            measured.overruns(),
            loop.stats().maximumMillis(),
            measured.heapPeak(),
            measured.heapLimit()));
    return OK;
  }

  private int reset(Audience to) {
    ticker.resetLoadTelemetry();
    info(to, "load telemetry reset");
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
        String.format(
            Locale.ROOT,
            "learning %s; applied %d; unavailable %d; authored-only %d; pending ticks %d; flag outages %d; model load rejects %d",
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
                String.format(
                    Locale.ROOT,
                    "inference submitted %d; skipped %d; rejected %d; deadline met %d; missed %d; expired %d; context drops %d; resets %d; max batch %d",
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
      info(sender, "no team has been dealt slots yet");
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
              String.format(
                  Locale.ROOT,
                  "%s: %s, objective %s, %d lanes, push %.2f, dealt at tick %d",
                  entry.getKey().value(),
                  plan.strategy().map(Object::toString).orElse("-"),
                  plan.objective().map(Object::toString).orElse("none"),
                  plan.lanes().size(),
                  plan.push(),
                  plan.dealtTick()));
          plan.assignment().entrySet().stream()
              .sorted(Map.Entry.comparingByValue())
              .forEach(held -> {
                var slot = plan.slot(held.getValue()).orElseThrow();
                info(
                    sender,
                    String.format(
                        Locale.ROOT,
                        "  %s holds %s (%s) at %.0f %.0f %.0f, lane %d",
                        holderName(held.getKey(), names),
                        slot.key(),
                        slot.role().name().toLowerCase(Locale.ROOT),
                        slot.pos().x(),
                        slot.pos().y(),
                        slot.pos().z(),
                        slot.lane()));
              });
        });
    if (sender instanceof Player player) {
      overlay.show(player);
      info(sender, "drawing slots (rings) and routes (trails) for 10 s");
    }
    return OK;
  }

  /**
   * The bot's personality name, else the name of the entity the session maps {@code id} to. Never
   * an id: a combatant nothing can name reads as {@link PlayerNames#UNKNOWN}.
   */
  private String holderName(CombatantId id, Map<CombatantId, String> names) {
    var known = names.get(id);
    if (known != null) {
      return known;
    }
    return roster
        .session()
        .flatMap(session -> session.ids().uuid(id))
        .flatMap(uuid ->
            roster
                .bot(uuid)
                .map(BotBody::name)
                .or(() -> roster.anyEntity(uuid).map(Player::getName)))
        .orElse(PlayerNames.UNKNOWN);
  }

  private int bot(Audience to, String name) {
    var found = roster.live().stream().filter(bot -> bot.name().equalsIgnoreCase(name)).findFirst();
    if (found.isEmpty()) {
      to.sendMessage(HouseStyle.error(LABEL, Component.text("no bot named " + name)));
      return 0;
    }
    var bot = found.orElseThrow();
    info(to, line(bot));
    var profile = bot.profile();
    if (profile.isEmpty()) {
      info(to, "not in a live match");
      return OK;
    }
    var id = profile.orElseThrow().id();
    var thought = loop.board().of(id);
    info(
        to,
        String.format(
            Locale.ROOT,
            "epoch %d; levers: reaction %.0f ms, aim %.2f deg, cps %.1f, awareness %.0f",
            loop.epoch(id),
            profile.orElseThrow().levers().reactionMs(),
            profile.orElseThrow().levers().aimErrorDeg(),
            profile.orElseThrow().levers().cps(),
            profile.orElseThrow().levers().awarenessRadius()));
    info(
        to,
        thought
            .map(t ->
                String.format(
                    Locale.ROOT,
                    "decision from tick %d (life %d): %s, target %s, %d waypoints, bomb %s,"
                        + " sees %d",
                    t.decision().snapshotTick(),
                    t.lifeEpoch(),
                    t.decision().option(),
                    t.decision().target().map(Object::toString).orElse("-"),
                    t.decision().waypoints().size(),
                    t.decision().bomb().map(Object::toString).orElse("-"),
                    t.percept().visible().size()))
            .orElse("no thought on the board yet"));
    info(
        to,
        "refusals " + bot.refusals() + bot.lastRefusal().map(r -> " (last " + r + ")").orElse(""));
    info(
        to,
        "movement recoveries "
            + bot.movementRecoveries()
            + bot.lastMovementProblem()
                .map(reason -> "; last " + reason + " at tick " + bot.lastMovementProblemTick())
                .orElse(""));
    return OK;
  }

  private static String line(BotBody bot) {
    var kit = bot.drafted().kit().name().toLowerCase(Locale.ROOT);
    var team = bot.profile().map(p -> p.team().value()).orElse("-");
    return String.format(
        Locale.ROOT,
        "%s [%s, %s] plan %s (age %d ticks) skill %.2f; movement problems this life %s%s",
        bot.name(),
        team,
        kit,
        bot.planLabel(),
        bot.decisionAge(),
        bot.drafted().personality().skill(),
        new java.util.TreeMap<>(bot.movementProblemsThisLife()),
        bot.lastStuck()
            .map(state -> "; last stuck at tick " + bot.lastStuckTick() + ": " + state)
            .orElse(""));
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
