package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.snd.adapter.content.SndConfig;
import com.shepherdjerred.thestorm.snd.app.BotBondView;
import com.shepherdjerred.thestorm.snd.app.BotDifficulty;
import com.shepherdjerred.thestorm.snd.app.JoinGate;
import com.shepherdjerred.thestorm.snd.app.SealedParticipants;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.killstreak.Killstreak;
import com.shepherdjerred.thestorm.snd.domain.killstreak.StreakLoadout;
import com.shepherdjerred.thestorm.snd.domain.kit.KitBook;
import com.shepherdjerred.thestorm.snd.domain.lobby.LobbySizing;
import com.shepherdjerred.thestorm.snd.domain.match.Ballot;
import com.shepherdjerred.thestorm.snd.domain.match.MatchError;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.snd.domain.match.Phase;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /snd}: join, leave, watch, pick, browse and buy kits, this week's free kits, credits, vote
 * for the map, see who is in and how long is left, the spectator tools, and the operator's tools to
 * run matches; plus {@code /suicide} inside a match.
 */
final class SndCommands {

  private static final int OK = Command.SINGLE_SUCCESS;
  private static final int BONDS_LIMIT = 10;
  private static final DateTimeFormatter BOND_DAY =
      DateTimeFormatter.ofPattern("yyyy-MM-dd").withZone(ZoneOffset.UTC);

  private final PaperContext context;
  private final MatchRunner runner;
  private final Watchers watchers;
  private final com.shepherdjerred.thestorm.snd.app.store.QuarantineStore quarantines;
  private final KitFactory kits;
  private final KitMenus menus;
  private final JoinGate gate;
  private final SndConfig config;
  private final Bots bots;
  private final Stats stats;
  private final Spectating spectating;
  private final TeamChat teamChat;
  private final MatchRestarts restarts;
  private final ExperienceCommands experience;

  /**
   * What the commands need.
   *
   * @param context the shared server services
   * @param runner the match
   * @param watchers players watching the match
   * @param kits the kits, for suggestions
   * @param menus the kit menu and shop
   * @param gate the managed rollout decision for joining
   * @param config the module settings
   * @param bots the bot roster, for the load test and status
   * @param stats statistics and match history
   * @param spectating the dead's and watchers' tools
   * @param teamChat the auto team chat toggle
   * @param quarantines the maps taken out of the rotation
   * @param restarts starting a new match once no human is left fighting
   */
  record Parts(
      PaperContext context,
      MatchRunner runner,
      Watchers watchers,
      KitFactory kits,
      KitMenus menus,
      JoinGate gate,
      SndConfig config,
      Bots bots,
      Stats stats,
      Spectating spectating,
      TeamChat teamChat,
      com.shepherdjerred.thestorm.snd.app.store.QuarantineStore quarantines,
      MatchRestarts restarts) {}

  SndCommands(Parts parts) {
    this.context = parts.context();
    this.runner = parts.runner();
    this.watchers = parts.watchers();
    this.quarantines = parts.quarantines();
    this.kits = parts.kits();
    this.menus = parts.menus();
    this.gate = parts.gate();
    this.config = parts.config();
    this.bots = parts.bots();
    this.stats = parts.stats();
    this.spectating = parts.spectating();
    this.teamChat = parts.teamChat();
    this.restarts = parts.restarts();
    this.experience = new ExperienceCommands(runner, kits);
  }

  void register(CommandRegistrar commands) {
    commands.register(tree());
    commands.register(suicide());
  }

  LiteralCommandNode<CommandSourceStack> suicide() {
    return Commands.literal("suicide")
        .requires(permission(SndPermissions.SUICIDE))
        .executes(ctx -> asPlayer(ctx, this::killSelf))
        .build();
  }

  private LiteralArgumentBuilder<CommandSourceStack> killstreaks() {
    return Commands.literal("killstreaks")
        .requires(permission(SndPermissions.PLAY))
        .executes(ctx -> asPlayer(ctx, player -> runner.streakPicker().open(player)))
        .then(
            Commands.argument("first", StringArgumentType.word())
                .suggests(suggest(SndCommands::rewardIds))
                .then(
                    Commands.argument("second", StringArgumentType.word())
                        .suggests(suggest(SndCommands::rewardIds))
                        .then(
                            Commands.argument("third", StringArgumentType.word())
                                .suggests(suggest(SndCommands::rewardIds))
                                .executes(ctx ->
                                    asPlayer(
                                        ctx,
                                        player ->
                                            selectRewards(
                                                player,
                                                List.of(
                                                    StringArgumentType.getString(ctx, "first"),
                                                    StringArgumentType.getString(ctx, "second"),
                                                    StringArgumentType.getString(
                                                        ctx, "third"))))))));
  }

  private static Collection<String> rewardIds() {
    return Arrays.stream(Killstreak.values())
        .map(reward -> reward.name().toLowerCase(Locale.ROOT).replace('_', '-'))
        .toList();
  }

  private void selectRewards(Player player, List<String> ids) {
    try {
      var choices =
          ids.stream()
              .map(id -> Killstreak.valueOf(id.toUpperCase(Locale.ROOT).replace('-', '_')))
              .toList();
      runner.streakPicker().select(player, new StreakLoadout(choices));
    } catch (IllegalArgumentException _) {
      Texts.error(player, SndCopy.commandKillstreaksInvalid(String.join(", ", rewardIds())));
    }
  }

  LiteralCommandNode<CommandSourceStack> tree() {
    var root = Commands.literal("snd");
    stats.addTo(root);
    root.executes(ctx -> usage(ctx.getSource().getSender()));
    for (var alias : List.of("join", "j")) {
      root.then(
          Commands.literal(alias)
              .requires(permission(SndPermissions.PLAY))
              .executes(ctx -> asPlayer(ctx, this::join)));
    }
    for (var alias : List.of("leave", "l")) {
      root.then(
          Commands.literal(alias)
              .requires(permission(SndPermissions.PLAY).or(permission(SndPermissions.SPECTATE)))
              .executes(ctx -> asPlayer(ctx, this::leave)));
    }
    root.then(
        Commands.literal("restart")
            .requires(permission(SndPermissions.PLAY).or(permission(SndPermissions.SPECTATE)))
            .executes(ctx -> asPlayer(ctx, restarts::request)));
    for (var alias : List.of("spectate", "spec", "s")) {
      root.then(spectate(alias));
    }
    for (var alias : List.of("teamchat", "tc")) {
      root.then(
          Commands.literal(alias)
              .requires(permission(SndPermissions.PLAY))
              .executes(ctx -> asPlayer(ctx, teamChat::toggle)));
    }
    return root.then(
            Commands.literal("recording")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> asPlayer(ctx, this::recordingStatus)))
        .then(killstreaks())
        .then(bonds())
        .then(
            Commands.literal("goto")
                .requires(permission(SndPermissions.SPECTATE))
                .then(
                    Commands.argument("player", StringArgumentType.word())
                        .suggests(suggest(this::followableNames))
                        .executes(ctx ->
                            asPlayer(
                                ctx,
                                player ->
                                    spectating
                                        .goTo(player, StringArgumentType.getString(ctx, "player"))
                                        .ifPresent(message -> Texts.error(player, message))))))
        .then(
            Commands.literal("kit")
                .requires(permission(SndPermissions.PLAY))
                .then(
                    Commands.argument("kit", StringArgumentType.word())
                        .suggests(suggest(kits::kitIds))
                        .executes(ctx ->
                            asPlayer(
                                ctx,
                                player ->
                                    pickKit(player, StringArgumentType.getString(ctx, "kit"))))))
        .then(
            Commands.literal("kits")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx ->
                    asPlayer(
                        ctx,
                        player ->
                            runner
                                .picker()
                                .open(player)
                                .ifPresent(message -> Texts.error(player, message)))))
        .then(
            Commands.literal("buy")
                .requires(permission(SndPermissions.PLAY))
                .then(
                    Commands.argument("kit", StringArgumentType.word())
                        .suggests(suggest(kits::kitIds))
                        .executes(ctx ->
                            asPlayer(
                                ctx,
                                player -> buy(player, StringArgumentType.getString(ctx, "kit"))))))
        .then(
            Commands.literal("rotation")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> rotation(ctx.getSource().getSender())))
        .then(
            Commands.literal("credits")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> asPlayer(ctx, this::credits)))
        .then(
            Commands.literal("maps")
                .requires(permission(SndPermissions.VOTE))
                .executes(ctx -> asPlayer(ctx, runner::openCandidates)))
        .then(
            Commands.literal("visit")
                .requires(permission(SndPermissions.PLAY))
                .then(
                    Commands.argument("map", StringArgumentType.word())
                        .suggests(suggest(this::ballotIds))
                        .executes(ctx ->
                            asPlayer(
                                ctx,
                                player ->
                                    runner
                                        .visitCandidate(
                                            player, StringArgumentType.getString(ctx, "map"))
                                        .ifPresent(error -> Texts.error(player, error))))))
        .then(
            Commands.literal("return")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> asPlayer(ctx, runner::returnFromCandidate)))
        .then(
            Commands.literal("vote")
                .requires(permission(SndPermissions.VOTE))
                .executes(ctx -> ballot(ctx.getSource().getSender()))
                .then(
                    Commands.argument("map", StringArgumentType.word())
                        .suggests(suggest(this::ballotIds))
                        .executes(ctx ->
                            asPlayer(
                                ctx,
                                player -> vote(player, StringArgumentType.getString(ctx, "map"))))))
        .then(
            Commands.literal("time")
                .requires(permission(SndPermissions.PLAY).or(permission(SndPermissions.SPECTATE)))
                .executes(ctx -> time(ctx.getSource().getSender())))
        .then(
            Commands.literal("who")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> who(ctx.getSource().getSender())))
        .then(
            Commands.literal("size")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> size(ctx.getSource().getSender())))
        .then(
            Commands.literal("options")
                .requires(permission(SndPermissions.PLAY))
                .executes(ctx -> asPlayer(ctx, player -> runner.lobbySettings().open(player))))
        .then(
            Commands.literal("settings")
                .requires(permission(SndPermissions.PLAY).or(permission(SndPermissions.SPECTATE)))
                .executes(ctx -> experience.read(ctx.getSource().getSender())))
        .then(admin())
        .build();
  }

  private LiteralArgumentBuilder<CommandSourceStack> bonds() {
    return Commands.literal("bonds")
        .requires(permission(SndPermissions.PLAY))
        .executes(ctx -> asPlayer(ctx, this::showBonds))
        .then(
            Commands.argument("bot", StringArgumentType.word())
                .suggests(this::suggestBondedBots)
                .executes(ctx ->
                    asPlayer(
                        ctx,
                        player ->
                            showBondDetail(player, StringArgumentType.getString(ctx, "bot")))));
  }

  private CompletableFuture<Suggestions> suggestBondedBots(
      CommandContext<CommandSourceStack> ctx, SuggestionsBuilder builder) {
    if (ctx.getSource().getSender() instanceof Player player) {
      var typed = builder.getRemaining().toLowerCase(Locale.ROOT);
      context
          .services()
          .find(BotBondView.class)
          .map(view -> view.bondedBotNames(player.getUniqueId()))
          .orElseGet(List::of)
          .stream()
          .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(typed))
          .forEach(builder::suggest);
    }
    return builder.buildFuture();
  }

  private void showBonds(Player player) {
    var view = context.services().find(BotBondView.class);
    if (view.isEmpty()) {
      Texts.error(player, SndCopy.commandBondsUnavailable());
      return;
    }
    var summaries = view.orElseThrow().bondsOf(player.getUniqueId(), BONDS_LIMIT);
    if (summaries.isEmpty()) {
      Texts.info(player, SndCopy.commandBondsEmpty());
      return;
    }
    Texts.info(player, SndCopy.commandBondsHeader(summaries.size()));
    for (var summary : summaries) {
      player.sendMessage(HouseStyle.info(Texts.LABEL, bondSummaryLine(summary)));
    }
    Texts.info(player, SndCopy.commandBondsFooter());
  }

  private static Component bondSummaryLine(BotBondView.Summary summary) {
    var memory = summary.headlineMemory().filter(value -> !value.isBlank());
    if (memory.isPresent()) {
      return MiniCopy.render(
          SndCopy.richBondSummaryMemory(),
          MiniCopy.text("name", summary.displayName()),
          MiniCopy.text("archetype", summary.archetype()),
          MiniCopy.text("level", summary.level()),
          MiniCopy.text("title", summary.levelTitle()),
          MiniCopy.text("progress", bondProgress(summary)),
          MiniCopy.text("together", summary.matchesTogether()),
          MiniCopy.text("memory", memory.orElseThrow()));
    }
    return MiniCopy.render(
        SndCopy.richBondSummary(),
        MiniCopy.text("name", summary.displayName()),
        MiniCopy.text("archetype", summary.archetype()),
        MiniCopy.text("level", summary.level()),
        MiniCopy.text("title", summary.levelTitle()),
        MiniCopy.text("progress", bondProgress(summary)),
        MiniCopy.text("together", summary.matchesTogether()));
  }

  private void showBondDetail(Player player, String botNameOrId) {
    var view = context.services().find(BotBondView.class);
    if (view.isEmpty()) {
      Texts.error(player, SndCopy.commandBondsUnavailable());
      return;
    }
    var found = view.orElseThrow().detail(player.getUniqueId(), botNameOrId);
    if (found.isEmpty()) {
      Texts.error(player, SndCopy.commandBondsNotFound(botNameOrId));
      return;
    }
    var detail = found.orElseThrow();
    var summary = detail.summary();
    player.sendMessage(
        HouseStyle.info(
            Texts.LABEL,
            MiniCopy.render(
                SndCopy.richBondDetailHeader(),
                MiniCopy.text("name", summary.displayName()),
                MiniCopy.text("archetype", summary.archetype()),
                MiniCopy.text("level", summary.level()),
                MiniCopy.text("title", summary.levelTitle()),
                MiniCopy.text("progress", bondProgress(summary)))));
    if (!detail.bio().isBlank()) {
      Texts.info(player, SndCopy.commandBondsBio(detail.bio()));
    }
    Texts.info(player, bondRecordLine(summary));
    Texts.info(
        player,
        SndCopy.commandBondsPerks(
            detail.perks().isEmpty()
                ? SndCopy.commandBondsPerksNone()
                : String.join("; ", detail.perks())));
    showBondMilestones(player, detail);
    showBondMemories(player, detail.memories());
  }

  private static String bondProgress(BotBondView.Summary summary) {
    return summary.nextLevelPoints() > summary.points()
        ? SndCopy.commandBondsProgress(summary.points(), summary.nextLevelPoints())
        : SndCopy.commandBondsProgressMax(summary.points());
  }

  private static String bondRecordLine(BotBondView.Summary summary) {
    return SndCopy.commandBondsRecord(
        summary.matchesTogether(),
        summary.matchesAgainst(),
        summary.sharedKills(),
        summary.clutchSaves(),
        summary.coObjectives(),
        summary.clutchWins(),
        summary.bestStandKills());
  }

  private static void showBondMilestones(Player player, BotBondView.Detail detail) {
    var unlocked = detail.summary().milestones();
    Texts.info(
        player,
        SndCopy.commandBondsMilestonesUnlocked(
            unlocked.isEmpty()
                ? SndCopy.commandBondsMilestonesNone()
                : String.join(", ", unlocked)));
    var remaining = detail.missingMilestones();
    Texts.info(
        player,
        SndCopy.commandBondsMilestonesRemaining(
            remaining.isEmpty()
                ? SndCopy.commandBondsMilestonesComplete()
                : String.join(", ", remaining)));
  }

  private static void showBondMemories(Player player, List<BotBondView.MemoryLine> memories) {
    if (memories.isEmpty()) {
      Texts.info(player, SndCopy.commandBondsMemoriesEmpty());
      return;
    }
    Texts.info(player, SndCopy.commandBondsMemoriesHeader());
    for (var memory : memories) {
      Texts.info(player, formatMemory(memory));
    }
  }

  private static String formatMemory(BotBondView.MemoryLine memory) {
    var date = BOND_DAY.format(memory.recordedAt());
    var mapPart = memory.mapId().isBlank() ? "" : " | " + memory.mapId();
    return SndCopy.commandBondsMemoryLine(date, mapPart, memory.kind(), memory.description());
  }

  private LiteralArgumentBuilder<CommandSourceStack> spectate(String literal) {
    return Commands.literal(literal)
        .requires(permission(SndPermissions.SPECTATE))
        .executes(ctx -> asPlayer(ctx, this::spectate))
        .then(
            Commands.literal("next")
                .executes(ctx ->
                    asPlayer(
                        ctx,
                        player ->
                            spectating
                                .cycle(player, 1)
                                .ifPresent(message -> Texts.error(player, message)))))
        .then(
            Commands.literal("previous")
                .executes(ctx ->
                    asPlayer(
                        ctx,
                        player ->
                            spectating
                                .cycle(player, -1)
                                .ifPresent(message -> Texts.error(player, message)))));
  }

  private LiteralArgumentBuilder<CommandSourceStack> admin() {
    var root =
        Commands.literal("admin")
            .requires(permission(SndPermissions.ADMIN))
            .then(sizeCommand())
            .then(experience.admin())
            .then(Commands.literal("status").executes(ctx -> status(ctx.getSource().getSender())))
            .then(Commands.literal("repair").executes(ctx -> repair(ctx.getSource().getSender())))
            .then(
                Commands.literal("loadtest")
                    .then(
                        Commands.argument(
                                "bots",
                                IntegerArgumentType.integer(1, config.match().maxCombatants()))
                            .executes(ctx ->
                                loadTest(
                                    ctx.getSource().getSender(),
                                    IntegerArgumentType.getInteger(ctx, "bots")))))
            .then(
                Commands.literal("showcase")
                    .executes(ctx ->
                        showcase(ctx.getSource().getSender(), config.match().targetCombatants()))
                    .then(
                        Commands.argument(
                                "count",
                                IntegerArgumentType.integer(2, config.match().maxCombatants()))
                            .executes(ctx ->
                                showcase(
                                    ctx.getSource().getSender(),
                                    IntegerArgumentType.getInteger(ctx, "count")))))
            .then(
                run("start")
                    .executes(ctx ->
                        refusal(
                            ctx, new MatchEvent.ForceStart(runner.now()), SndCopy.adminStarted())))
            .then(
                run("stop")
                    .executes(ctx -> refusal(ctx, new MatchEvent.Stop(), SndCopy.adminStopped())))
            .then(run("forcestop").executes(ctx -> forceStop(ctx.getSource().getSender())))
            .then(
                run("skip")
                    .executes(ctx ->
                        refusal(ctx, new MatchEvent.Skip(runner.now()), SndCopy.adminMovedOn())))
            .then(
                run("extend")
                    .then(
                        Commands.argument("seconds", IntegerArgumentType.integer(1, 600))
                            .executes(ctx ->
                                refusal(
                                    ctx,
                                    new MatchEvent.Extend(
                                        Duration.ofSeconds(
                                            IntegerArgumentType.getInteger(ctx, "seconds"))),
                                    SndCopy.adminExtended()))));
    return adminMapCommands(root);
  }

  private LiteralArgumentBuilder<CommandSourceStack> adminMapCommands(
      LiteralArgumentBuilder<CommandSourceStack> root) {
    return root.then(
            run("setmap")
                .then(
                    Commands.argument("map", StringArgumentType.word())
                        .suggests(suggest(this::mapIds))
                        .executes(ctx ->
                            setMap(
                                ctx.getSource().getSender(),
                                StringArgumentType.getString(ctx, "map")))))
        .then(
            run("team")
                .then(
                    Commands.argument("player", StringArgumentType.word())
                        .suggests(suggest(this::memberNames))
                        .then(
                            Commands.argument("team", StringArgumentType.word())
                                .suggests(suggest(SndCommands::teamNames))
                                .executes(ctx ->
                                    team(
                                        ctx.getSource().getSender(),
                                        StringArgumentType.getString(ctx, "player"),
                                        StringArgumentType.getString(ctx, "team"))))))
        .then(
            run("forcekit")
                .then(
                    Commands.argument("player", StringArgumentType.word())
                        .suggests(suggest(this::memberNames))
                        .then(
                            Commands.argument("kit", StringArgumentType.word())
                                .suggests(suggest(kits::kitIds))
                                .executes(ctx ->
                                    forceKit(
                                        ctx.getSource().getSender(),
                                        StringArgumentType.getString(ctx, "player"),
                                        StringArgumentType.getString(ctx, "kit"))))))
        .then(
            run("quarantine")
                .then(
                    Commands.argument("map", StringArgumentType.word())
                        .suggests(suggest(this::mapIds))
                        .executes(ctx ->
                            quarantine(
                                ctx.getSource().getSender(),
                                StringArgumentType.getString(ctx, "map")))))
        .then(
            run("unquarantine")
                .then(
                    Commands.argument("map", StringArgumentType.word())
                        .suggests(suggest(this::mapIds))
                        .executes(ctx ->
                            unquarantine(
                                ctx.getSource().getSender(),
                                StringArgumentType.getString(ctx, "map")))));
  }

  private static LiteralArgumentBuilder<CommandSourceStack> run(String name) {
    return Commands.literal(name).requires(permission(SndPermissions.RUN));
  }

  private static int usage(CommandSender sender) {
    Texts.info(sender, SndCopy.commandUsage());
    return OK;
  }

  private LiteralCommandNode<CommandSourceStack> sizeCommand() {
    var command = Commands.literal("size").executes(ctx -> size(ctx.getSource().getSender()));
    for (var mode :
        java.util.List.of(
            LobbySizing.Mode.AUTO,
            LobbySizing.Mode.SMALL,
            LobbySizing.Mode.MEDIUM,
            LobbySizing.Mode.LARGE)) {
      command.then(
          Commands.literal(mode.name().toLowerCase(Locale.ROOT))
              .executes(
                  ctx -> setSize(ctx.getSource().getSender(), new LobbySizing.Selection(mode, 0))));
    }
    command.then(
        Commands.literal("team")
            .then(
                Commands.argument(
                        "players",
                        IntegerArgumentType.integer(1, config.match().maxCombatants() / 2))
                    .executes(ctx ->
                        setSize(
                            ctx.getSource().getSender(),
                            new LobbySizing.Selection(
                                LobbySizing.Mode.TEAM,
                                IntegerArgumentType.getInteger(ctx, "players"))))));
    return command.build();
  }

  /**
   * The map lobby sizes are read from: the one being played, else the vote's choice, else the first
   * map on the ballot.
   */
  private Optional<com.shepherdjerred.thestorm.snd.domain.map.MapDefinition> sizingMap() {
    var current = runner.currentMap().map(MapWorld::definition);
    if (current.isPresent()) {
      return current;
    }
    return runner
        .match()
        .ballot()
        .flatMap(ballot ->
            ballot
                .chosen()
                .or(() -> ballot.candidates().stream().findFirst().map(Ballot.Candidate::mapId)))
        .flatMap(id -> runner.rotation().byId(id))
        .map(MapWorld::definition);
  }

  private int setSize(CommandSender sender, LobbySizing.Selection selection) {
    if (!runner.ready()) {
      Texts.error(sender, SndCopy.commandMatchPreparing());
      return 0;
    }
    var teams = sizingMap().map(map -> map.teams().size()).orElse(2);
    if (selection.mode() == LobbySizing.Mode.TEAM
        && (long) selection.count() * teams > config.match().maxCombatants()) {
      Texts.error(sender, SndCopy.adminSizeExceedsCap());
      return 0;
    }
    runner.lobbySizes().select(selection);
    Texts.info(sender, SndCopy.adminSizeSaved());
    return size(sender);
  }

  private int size(CommandSender sender) {
    if (!runner.ready()) {
      Texts.info(sender, SndCopy.commandMatchPreparing());
      return OK;
    }
    var chosen = sizingMap();
    if (chosen.isEmpty()) {
      Texts.info(sender, SndCopy.commandSizeNoMap());
      return OK;
    }
    var map = chosen.orElseThrow();
    var sizes = LobbySizing.recommend(map, config.match().maxCombatants());
    var teams = map.teams().size();
    Texts.info(sender, SndCopy.commandSizeMap(map.name(), teams, sizes.footprint()));
    Texts.info(
        sender,
        SndCopy.commandSizePresets(
            presetDescription(sizes.small(), teams),
            presetDescription(sizes.medium(), teams),
            presetDescription(sizes.large(), teams)));
    var preference = runner.lobbySizes().selection();
    var target = runner.lobbySizes().target(map);
    Texts.info(
        sender,
        SndCopy.commandSizeNextDraft(
            preference.mode().name().toLowerCase(Locale.ROOT),
            preference.mode() == LobbySizing.Mode.TEAM ? " " + preference.count() : "",
            sizeDescription(target, teams),
            Math.max(0, target - runner.humans()),
            runner.humans(),
            config.match().maxCombatants()));
    if (runner.lobbySizes().drafted() > 0) {
      Texts.info(sender, SndCopy.commandSizeAlreadyDrafted(runner.lobbySizes().drafted()));
    }
    return OK;
  }

  private static String sizeDescription(int total, int teams) {
    return SndCopy.commandSizeDescription(
        total, total / teams, total % teams == 0 ? "" : "-" + (total / teams + 1));
  }

  private String presetDescription(int total, int teams) {
    return SndCopy.commandSizePresetDescription(
        sizeDescription(total, teams), Math.max(0, total - runner.humans()));
  }

  private void recordingStatus(Player player) {
    runner.recordingStatus(player).forEach(line -> Texts.info(player, line));
  }

  /** Creative and other sealed worlds stay out. The lobby and maps may still play. */
  private boolean outside(Player player) {
    var world = player.getWorld();
    return SealedParticipants.blocked(context.sealed().isSealed(world), context.ours(world));
  }

  /**
   * The managed flag decides, off the main thread; the match decides after. Someone who left the
   * match under way goes back to their team, dead, to watch it out; otherwise a match already under
   * way makes the player a watcher who joins the next one.
   */
  private void join(Player player) {
    context.onMain(
        gate.allows(player.getUniqueId()),
        allowed -> {
          if (!allowed) {
            Texts.error(player, SndCopy.commandJoinNotOpen());
            return;
          }
          if (!player.isOnline()) {
            return;
          }
          if (outside(player)) {
            Texts.error(player, SndCopy.commandJoinSealedWorld());
            return;
          }
          if (rejoins(player)) {
            rejoin(player).ifPresent(message -> Texts.error(player, message));
            return;
          }
          if (watchers.watching(player.getUniqueId())) {
            watchers.join(player).ifPresent(message -> Texts.error(player, message));
            return;
          }
          if (runner.underWay() && !runner.showcase()) {
            watchers
                .watchThenJoin(player)
                .ifPresentOrElse(
                    message -> Texts.error(player, message),
                    () -> Texts.info(player, SndCopy.commandJoinUnderWay()));
            return;
          }
          runner.admit(player).ifPresent(message -> Texts.error(player, message));
        },
        "evaluate the rwf join flag for " + player.getName());
  }

  /** Whether {@code player} left the match under way and may come back to their team, dead. */
  private boolean rejoins(Player player) {
    return runner.ready() && RunnerRules.mayRejoin(runner.match(), player.getUniqueId());
  }

  /**
   * Back to the team they left, under the snapshot they watched with if they were watching. Joining
   * a match the player left takes them back to it.
   */
  private Optional<String> rejoin(Player player) {
    return watchers.watching(player.getUniqueId()) ? watchers.rejoin(player) : runner.admit(player);
  }

  /** Watching is behind the same managed flag as joining: it shows the game. */
  private void spectate(Player player) {
    context.onMain(
        gate.allows(player.getUniqueId()),
        allowed -> {
          if (!allowed) {
            Texts.error(player, SndCopy.commandJoinNotOpen());
            return;
          }
          if (!player.isOnline()) {
            return;
          }
          if (outside(player)) {
            Texts.error(player, SndCopy.commandJoinSealedWorld());
            return;
          }
          watchers.watch(player).ifPresent(message -> Texts.error(player, message));
        },
        "evaluate the rwf join flag for watcher " + player.getName());
  }

  private void leave(Player player) {
    if (watchers.leave(player)) {
      return;
    }
    runner.leave(player).ifPresent(error -> Texts.error(player, error));
  }

  private void pickKit(Player player, String kit) {
    runner.picker().pick(player, kit).ifPresent(error -> Texts.error(player, error));
  }

  /** Buys {@code kitId} at once, as the menu's CONFIRM does. */
  private void buy(Player player, String kitId) {
    var kit = KitBook.byId(kitId);
    if (kit.isEmpty()) {
      Texts.error(player, MatchError.UNKNOWN_KIT);
      return;
    }
    menus.buy(player, kit.orElseThrow(), bought -> {});
  }

  /** This week's free kits and when they change. */
  private int rotation(CommandSender sender) {
    var now = context.time().instant();
    var armory = menus.armory();
    var free = armory.rotation(now);
    Texts.info(
        sender,
        SndCopy.commandRotationLine(
            String.join(
                ", ",
                free.stream()
                    .map(kit ->
                        SndCopy.commandRotationKitEntry(kit.name(), kit.tier().displayName()))
                    .toList()),
            KitMenu.left(KitMenu.until(now, armory.rotationEnds(now)))));
    return OK;
  }

  /** The player's Red Warfare credits. */
  private void credits(Player player) {
    menus
        .armory()
        .credits(
            player.getUniqueId(),
            credits ->
                Texts.info(
                    player,
                    credits == 1
                        ? SndCopy.commandCreditsBalanceOne(credits)
                        : SndCopy.commandCreditsBalanceMany(credits)));
  }

  /** {@code /suicide}: a living member in a live match dies, credited as a suicide. */
  private void killSelf(Player player) {
    if (!runner.fighting(player.getUniqueId())) {
      Texts.error(player, SndCopy.commandSuicideNotFighting());
      return;
    }
    runner.suicide(player);
  }

  private void vote(Player player, String mapId) {
    if (!runner.features().matchFlow()) {
      Texts.error(player, SndCopy.commandVoteNotOpen());
      return;
    }
    runner.vote(player, mapId).ifPresent(error -> Texts.error(player, error));
  }

  private int ballot(CommandSender sender) {
    var ballot = runner.match().ballot().filter(Ballot::opened);
    if (ballot.isEmpty() || !runner.features().matchFlow()) {
      Texts.info(sender, SndCopy.commandBallotNone());
      return OK;
    }
    for (var line : LobbyDisplays.ballotLines(ballot.orElseThrow())) {
      Texts.info(sender, line);
    }
    var ids = ballot.orElseThrow().candidates().stream().map(Ballot.Candidate::mapId).toList();
    Texts.info(sender, SndCopy.commandBallotVoteHint(String.join("|", ids)));
    return OK;
  }

  private int time(CommandSender sender) {
    var snapshot = runner.current();
    if (snapshot.isEmpty()) {
      Texts.info(sender, SndCopy.commandMatchPreparing());
      return OK;
    }
    var view = snapshot.orElseThrow();
    if (runner.match().phase() instanceof Phase.Live live) {
      // Red Warfare's /time: how long the game has run and, before it starts, the poison.
      Texts.timeProgress(
              Duration.between(live.startedAt(), view.now()),
              view.poison().map(MatchSnapshot.PoisonView::untilDamage))
          .forEach(sender::sendMessage);
      return OK;
    }
    var phase = view.phase().name().toLowerCase(Locale.ROOT);
    var until =
        view.startsAt()
            .map(at -> Duration.between(view.now(), at))
            .filter(left -> !left.isNegative())
            .map(left -> SndCopy.commandTimeUntil(left.toSeconds()));
    var poison =
        view.poison()
            .map(p -> SndCopy.commandTimePoisonIn(Math.max(0, p.untilDamage().toSeconds())));
    Texts.info(sender, SndCopy.commandTimePhase(phase, until.orElse(""), poison.orElse("")));
    return OK;
  }

  private int who(CommandSender sender) {
    var snapshot = runner.current();
    if (snapshot.isEmpty()) {
      Texts.info(sender, SndCopy.commandMatchPreparing());
      return OK;
    }
    var view = snapshot.orElseThrow();
    Texts.info(
        sender,
        SndCopy.commandWhoHeader(
            view.phase().name().toLowerCase(Locale.ROOT),
            view.mapId().map(SndCopy::commandWhoOnMap).orElse(""),
            view.combatants().size()));
    // Teams are dealt as the match freezes; before that everyone is in the lobby.
    if (view.teams().isEmpty() || view.combatants().stream().allMatch(c -> c.team().isEmpty())) {
      Texts.info(sender, SndCopy.commandWhoLobby(names(view, Optional.empty())));
      return OK;
    }
    for (var team : view.teams()) {
      Texts.info(
          sender, SndCopy.commandWhoTeam(team.displayName(), names(view, Optional.of(team))));
    }
    return OK;
  }

  private static String names(MatchSnapshot view, Optional<TeamColor> team) {
    var joined =
        view.combatants().stream()
            .filter(c -> team.isEmpty() || c.team().equals(team))
            .map(c ->
                c.name()
                    + (c.id().isBot() ? Scoreboards.BOT_SUFFIX : "")
                    + c.kit().map(SndCopy::commandWhoKitTag).orElse("")
                    + (c.alive() ? "" : SndCopy.commandWhoOutTag()))
            .toList();
    return joined.isEmpty() ? SndCopy.commandWhoNobody() : String.join(", ", joined);
  }

  private int status(CommandSender sender) {
    var match = runner.match();
    Texts.info(
        sender,
        SndCopy.adminStatusReady(
            runner.ready(), match.phase().getClass().getSimpleName(), runner.features()));
    Texts.info(
        sender,
        SndCopy.adminStatusMatch(
            match.matchId(),
            match.map().map(m -> m.id()).orElseGet(SndCopy::adminStatusNone),
            runner.humans(),
            match.members().size() - runner.humans(),
            bots.roster().isPresent()
                ? SndCopy.adminStatusPresent()
                : SndCopy.adminStatusAbsent()));
    var session = runner.session();
    Texts.info(
        sender,
        SndCopy.adminStatusBotTier(
            runner.population().tier().map(BotDifficulty::key).orElseGet(SndCopy::adminStatusNone),
            session.selected().difficulty().key(),
            session.locked() ? SndCopy.adminStatusNextRound() : ""));
    if (runner.features().botCheats()) {
      Texts.info(
          sender,
          SndCopy.adminStatusBotCheats(
              BotCopy.cheatList(runner.population().cheats()),
              BotCopy.cheatList(session.selected().cheats()),
              session.locked() ? SndCopy.adminStatusNextRound() : ""));
    }
    Texts.info(
        sender,
        SndCopy.adminStatusWatchers(
            watchers.count(),
            runner.showcase() ? SndCopy.adminStatusYes() : SndCopy.adminStatusNo(),
            runner.arriving(),
            runner.rotation().playable().size()));
    runner
        .currentMap()
        .ifPresent(map ->
            Texts.info(sender, SndCopy.adminStatusMap(map.id(), map.busy(), map.crateredBlocks())));
    var lobby = runner.lobbyRoom();
    Texts.info(sender, SndCopy.adminStatusLobby(lobby.ready(), lobby.busy()));
    return OK;
  }

  private int repair(CommandSender sender) {
    if (!runner.ready() || runner.match().phase().started()) {
      Texts.error(sender, SndCopy.adminRepairBetweenMatches());
      return OK;
    }
    var lobby = runner.lobbyRoom();
    var current = runner.currentMap();
    if (lobby.busy() || current.filter(MapWorld::busy).isPresent()) {
      Texts.error(sender, SndCopy.adminRepairBusy());
      return OK;
    }
    Texts.info(
        sender,
        SndCopy.adminRepairVerifying(
            current.map(m -> SndCopy.adminRepairAndMap(m.id())).orElse("")));
    lobby.verifyAndRepair(intact -> {
      Texts.info(
          sender, intact ? SndCopy.adminRepairLobbyIntact() : SndCopy.adminRepairLobbyFailed());
      current.ifPresent(map ->
          map.verifyAndRepair(ok ->
              Texts.info(
                  sender,
                  ok ? SndCopy.adminRepairMapIntact(map.id()) : SndCopy.adminRepairMapFailed())));
    });
    return OK;
  }

  private int loadTest(CommandSender sender, int count) {
    if (!config.loadtest().enabled()) {
      Texts.error(sender, SndCopy.adminLoadtestDisabled());
      return OK;
    }
    if (bots.roster().isEmpty()) {
      Texts.error(sender, SndCopy.adminLoadtestNoRoster());
      return OK;
    }
    var joined = runner.loadTest(count);
    Texts.info(sender, SndCopy.adminLoadtestAdded(joined));
    return OK;
  }

  private int showcase(CommandSender sender, int count) {
    var refusal = runner.startShowcase(count);
    if (refusal.isPresent()) {
      Texts.error(sender, refusal.orElseThrow());
    } else {
      Texts.info(sender, SndCopy.adminShowcaseStarted(count));
    }
    return OK;
  }

  /** Sends {@code event} as an operator; says why it was refused, or {@code done}. */
  private int refusal(CommandContext<CommandSourceStack> ctx, MatchEvent event, String done) {
    var sender = ctx.getSource().getSender();
    if (!runner.ready()) {
      Texts.error(sender, SndCopy.commandMatchPreparing());
      return OK;
    }
    runner
        .handle(event)
        .ifPresentOrElse(error -> Texts.error(sender, error), () -> Texts.info(sender, done));
    return OK;
  }

  /** Stops the match even while it resets: everyone carried over is let go too. */
  private int forceStop(CommandSender sender) {
    runner.forceStop();
    Texts.info(sender, SndCopy.adminForceStopped());
    return OK;
  }

  private int setMap(CommandSender sender, String mapId) {
    var map = runner.rotation().byId(mapId);
    if (map.isEmpty()) {
      Texts.error(sender, SndCopy.adminMapNotInRotation(mapId));
      return OK;
    }
    var definition = map.orElseThrow().definition();
    runner
        .handle(
            new MatchEvent.SetMap(
                new Ballot.Candidate(definition.id(), definition.name(), definition.author())))
        .ifPresentOrElse(
            error -> Texts.error(sender, error),
            () -> Texts.info(sender, SndCopy.adminSetmapDone(definition.name())));
    return OK;
  }

  private int team(CommandSender sender, String name, String teamName) {
    var team =
        Arrays.stream(TeamColor.values())
            .filter(color -> color.name().equalsIgnoreCase(teamName))
            .findFirst();
    if (team.isEmpty()) {
      Texts.error(sender, SndCopy.adminTeamUnknown(teamName));
      return OK;
    }
    var member = runner.match().members().stream().filter(m -> m.name().equals(name)).findFirst();
    if (member.isEmpty()) {
      Texts.error(sender, Texts.describe(MatchError.NOT_A_MEMBER));
      return OK;
    }
    runner
        .handle(new MatchEvent.AssignTeam(member.orElseThrow().id(), team.orElseThrow()))
        .ifPresentOrElse(
            error -> Texts.error(sender, error),
            () ->
                Texts.info(
                    sender, SndCopy.adminTeamAssigned(name, team.orElseThrow().displayName())));
    return OK;
  }

  private int forceKit(CommandSender sender, String name, String kit) {
    var member = runner.match().members().stream().filter(m -> m.name().equals(name)).findFirst();
    if (member.isEmpty()) {
      Texts.error(sender, Texts.describe(MatchError.NOT_A_MEMBER));
      return OK;
    }
    runner
        .handle(new MatchEvent.ForceKit(member.orElseThrow().id(), kit))
        .ifPresentOrElse(
            error -> Texts.error(sender, error),
            () -> Texts.info(sender, SndCopy.adminForcekitDone(name, kit)));
    return OK;
  }

  private int quarantine(CommandSender sender, String mapId) {
    try {
      if (!runner.rotation().quarantine(mapId)) {
        Texts.error(sender, SndCopy.adminMapNotInRotation(mapId));
        return OK;
      }
    } catch (IllegalStateException last) {
      Texts.error(sender, SndCopy.adminQuarantineLastMap());
      return OK;
    }
    runner
        .handle(new MatchEvent.MapQuarantined(mapId))
        .ifPresent(error -> {
          throw new IllegalStateException("quarantined map stayed on the ballot: " + error);
        });
    context.onMain(
        quarantines.quarantine(
            mapId, "quarantined by an operator", sender.getName(), context.time().instant()),
        ignored -> Texts.info(sender, SndCopy.adminQuarantineDone(mapId)),
        "quarantine rwf map " + mapId);
    return OK;
  }

  private int unquarantine(CommandSender sender, String mapId) {
    if (!runner.rotation().release(mapId)) {
      Texts.error(sender, SndCopy.adminUnquarantineNotQuarantined(mapId));
      return OK;
    }
    context.onMain(
        quarantines.release(mapId),
        ignored -> Texts.info(sender, SndCopy.adminUnquarantineDone(mapId)),
        "release rwf map " + mapId);
    return OK;
  }

  private Collection<String> ballotIds() {
    return runner
        .match()
        .ballot()
        .map(ballot -> ballot.candidates().stream().map(Ballot.Candidate::mapId).toList())
        .orElseGet(List::of);
  }

  private Collection<String> mapIds() {
    return runner.rotation().playable().stream().map(MapWorld::id).toList();
  }

  private Collection<String> memberNames() {
    return runner.match().members().stream().map(m -> m.name()).toList();
  }

  private Collection<String> followableNames() {
    return runner.followable().stream().map(Player::getName).toList();
  }

  private static Collection<String> teamNames() {
    return Arrays.stream(TeamColor.values()).map(c -> c.name().toLowerCase(Locale.ROOT)).toList();
  }

  static Predicate<CommandSourceStack> permission(String permission) {
    return source -> source.getSender().hasPermission(permission);
  }

  static int asPlayer(CommandContext<CommandSourceStack> ctx, Consumer<Player> action) {
    if (ctx.getSource().getSender() instanceof Player player) {
      action.accept(player);
      return OK;
    }
    Texts.error(ctx.getSource().getSender(), SndCopy.commandPlayersOnly());
    return 0;
  }

  static SuggestionProvider<CommandSourceStack> suggest(Supplier<Collection<String>> options) {
    return (ctx, builder) -> {
      var typed = builder.getRemaining().toLowerCase(Locale.ROOT);
      options.get().stream()
          .filter(option -> option.toLowerCase(Locale.ROOT).startsWith(typed))
          .forEach(builder::suggest);
      return builder.buildFuture();
    };
  }
}
