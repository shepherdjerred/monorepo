package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.game.GameEvent;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** {@code /arena}: join, leave, spectate, pick a class, ready, the leaderboard and admin tools. */
final class ArenaCommands {

  private static final int OK = Command.SINGLE_SUCCESS;
  private static final int TOP_ROWS = 10;
  private static final int TARGET_REACH = 6;
  private static final String DEFAULT_ARENA = "colosseum";

  private final PaperContext context;
  private final Arenas arenas;
  private final ClassBook classes;
  private final LeaderboardStore leaderboard;

  ArenaCommands(
      PaperContext context, Arenas arenas, ClassBook classes, LeaderboardStore leaderboard) {
    this.context = context;
    this.arenas = arenas;
    this.classes = classes;
    this.leaderboard = leaderboard;
  }

  void register(CommandRegistrar commands) {
    commands.register(tree());
  }

  LiteralCommandNode<CommandSourceStack> tree() {
    var root =
        Commands.literal("arena").executes(context -> usage(context.getSource().getSender()));
    for (var alias : List.of("join", "j")) {
      root.then(joinCommand(alias));
    }
    for (var alias : List.of("spec", "s", "spectate")) {
      root.then(specCommand(alias));
    }
    for (var alias : List.of("leave", "l")) {
      root.then(leaveCommand(alias));
    }
    for (var alias : List.of("class", "c", "kit")) {
      root.then(classCommand(alias));
    }
    for (var alias : List.of("ready", "r")) {
      root.then(readyCommand(alias));
    }
    for (var alias : List.of("pick", "package", "upgrade")) {
      root.then(pickCommand(alias));
    }
    for (var alias : List.of("list", "arenas")) {
      root.then(listCommand(alias));
    }
    for (var alias : List.of("top", "lb", "leaderboard")) {
      root.then(topCommand(alias));
    }
    root.then(
        Commands.literal("here")
            .requires(permission(ArenaPermissions.ADMIN))
            .executes(context -> asPlayer(context, ArenaCommands::here)));
    for (var alias : List.of("start", "forcestart")) {
      root.then(
          Commands.literal(alias)
              .requires(permission(ArenaPermissions.ADMIN))
              .then(adminArenaArgument(this::start)));
    }
    for (var alias : List.of("stop", "forceend", "end")) {
      root.then(
          Commands.literal(alias)
              .requires(permission(ArenaPermissions.ADMIN))
              .then(adminArenaArgument(this::stop)));
    }
    return root.build();
  }

  private LiteralArgumentBuilder<CommandSourceStack> joinCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.PLAY))
        .executes(context -> asPlayer(context, this::joinDefault))
        .then(
            arenaArgument(this::join)
                .then(
                    Commands.argument(
                            "round",
                            com.mojang.brigadier.arguments.IntegerArgumentType.integer(1, 1000))
                        .requires(permission(ArenaPermissions.DEBUG))
                        .executes(command ->
                            asPlayer(
                                command,
                                player ->
                                    arenas
                                        .byId(StringArgumentType.getString(command, "arena"))
                                        .ifPresentOrElse(
                                            runner ->
                                                arenas
                                                    .admissions()
                                                    .joinDebug(
                                                        player,
                                                        runner,
                                                        com.mojang.brigadier.arguments
                                                            .IntegerArgumentType.getInteger(
                                                            command, "round")),
                                            () ->
                                                Texts.error(
                                                    player,
                                                    ArenaCopy.commandUnknownArenaShort()))))));
  }

  private LiteralArgumentBuilder<CommandSourceStack> specCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.SPECTATE))
        .executes(context -> asPlayer(context, this::spectateDefault))
        .then(arenaArgument(this::spectate));
  }

  private LiteralArgumentBuilder<CommandSourceStack> leaveCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.PLAY))
        .executes(context -> asPlayer(context, this::leave));
  }

  private LiteralArgumentBuilder<CommandSourceStack> classCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.PLAY))
        .then(
            Commands.argument("class", StringArgumentType.word())
                .suggests(
                    suggest(() ->
                        java.util.stream.Stream.concat(
                                classes.classes().keySet().stream(),
                                java.util.Arrays.stream(
                                        com.shepherdjerred.thestorm.arena.domain.survival
                                            .SurvivalClass.values())
                                    .map(c -> c.name().toLowerCase(Locale.ROOT)))
                            .toList()))
                .executes(context ->
                    asPlayer(
                        context,
                        player ->
                            pickClass(player, StringArgumentType.getString(context, "class")))));
  }

  private LiteralArgumentBuilder<CommandSourceStack> readyCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.PLAY))
        .executes(context -> asPlayer(context, this::ready));
  }

  private LiteralArgumentBuilder<CommandSourceStack> pickCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.PLAY))
        .executes(context -> asPlayer(context, this::pickCarePackage));
  }

  private LiteralArgumentBuilder<CommandSourceStack> listCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.PLAY))
        .executes(context -> list(context.getSource().getSender()));
  }

  private LiteralArgumentBuilder<CommandSourceStack> topCommand(String literal) {
    return Commands.literal(literal)
        .requires(permission(ArenaPermissions.TOP))
        .executes(context -> topDefault(context.getSource().getSender()))
        .then(
            Commands.argument("arena", StringArgumentType.word())
                .suggests(suggest(arenas::ids))
                .executes(context ->
                    top(
                        context.getSource().getSender(),
                        StringArgumentType.getString(context, "arena"))));
  }

  private Optional<ArenaRunner> defaultArena() {
    var colosseum = arenas.byId(DEFAULT_ARENA);
    if (colosseum.isPresent()) {
      return colosseum;
    }
    var all = arenas.all();
    return all.size() == 1 ? Optional.of(all.iterator().next()) : Optional.empty();
  }

  /**
   * A bare join goes to the arena a friend is in, preferring one still gathering, and otherwise to
   * the default arena. With the friends module off there is no friend to follow.
   */
  private void joinDefault(Player player) {
    var withFriend = friendsArena(player);
    if (withFriend.isPresent()) {
      Texts.info(player, ArenaCopy.commandJoiningFriend(withFriend.orElseThrow().id()));
    }
    withFriend
        .or(this::defaultArena)
        .ifPresentOrElse(runner -> join(player, runner), () -> list(player));
  }

  private Optional<ArenaRunner> friendsArena(Player player) {
    return context
        .friends()
        .flatMap(friends ->
            friends.friendsOf(player.getUniqueId()).stream()
                .map(arenas::of)
                .flatMap(Optional::stream)
                .min(Comparator.comparing(ArenaRunner::running).thenComparing(ArenaRunner::id)));
  }

  private void spectateDefault(Player player) {
    defaultArena().ifPresentOrElse(runner -> spectate(player, runner), () -> list(player));
  }

  private int topDefault(CommandSender sender) {
    return defaultArena().map(runner -> top(sender, runner.id())).orElseGet(() -> list(sender));
  }

  private RequiredArgumentBuilder<CommandSourceStack, String> arenaArgument(
      BiConsumer<Player, ArenaRunner> action) {
    return Commands.argument("arena", StringArgumentType.word())
        .suggests(suggest(arenas::ids))
        .executes(context ->
            asPlayer(
                context,
                player -> {
                  var id = StringArgumentType.getString(context, "arena");
                  arenas
                      .byId(id)
                      .ifPresentOrElse(
                          runner -> action.accept(player, runner),
                          () -> Texts.error(player, ArenaCopy.commandUnknownArena(id)));
                }));
  }

  private RequiredArgumentBuilder<CommandSourceStack, String> adminArenaArgument(
      BiConsumer<CommandSender, ArenaRunner> action) {
    return Commands.argument("arena", StringArgumentType.word())
        .suggests(suggest(arenas::ids))
        .executes(context -> {
          var sender = context.getSource().getSender();
          var id = StringArgumentType.getString(context, "arena");
          arenas
              .byId(id)
              .ifPresentOrElse(
                  runner -> action.accept(sender, runner),
                  () -> Texts.error(sender, ArenaCopy.commandUnknownArena(id)));
          return OK;
        });
  }

  private void join(Player player, ArenaRunner runner) {
    arenas.admissions().join(player, runner);
  }

  private void spectate(Player player, ArenaRunner runner) {
    arenas.admissions().spectate(player, runner);
  }

  private void leave(Player player) {
    if (arenas.leaveDuel(player)) return;
    arenas
        .of(player.getUniqueId())
        .ifPresentOrElse(
            runner ->
                runner
                    .handle(new GameEvent.Leave(player.getUniqueId()))
                    .ifPresent(error -> Texts.error(player, error)),
            () -> Texts.error(player, ArenaCopy.commandNotInArena()));
  }

  /** Picks a class, checking the class's permission if it is advanced. */
  void pickClass(Player player, String kit) {
    var runner = arenas.of(player.getUniqueId());
    if (runner.isEmpty()) {
      Texts.error(player, ArenaCopy.commandNotInArena());
      return;
    }
    var permitted =
        classes
            .find(kit)
            .map(c -> !c.advanced() || player.hasPermission(ClassBook.permission(kit)))
            .orElse(true);
    runner
        .orElseThrow()
        .handle(new GameEvent.PickClass(player.getUniqueId(), kit, permitted))
        .ifPresent(error -> Texts.error(player, error));
  }

  void ready(Player player) {
    arenas
        .of(player.getUniqueId())
        .ifPresentOrElse(
            runner ->
                runner
                    .handle(new GameEvent.Ready(player.getUniqueId()))
                    .ifPresent(error -> Texts.error(player, error)),
            () -> Texts.error(player, ArenaCopy.commandNotInArena()));
  }

  private void pickCarePackage(Player player) {
    var runner = arenas.of(player.getUniqueId());
    if (runner.isEmpty() || !(runner.orElseThrow() instanceof GameRunner classic)) {
      Texts.error(player, ArenaCopy.commandNotInArena());
      return;
    }
    if (!classic.isFighter(player.getUniqueId())) {
      Texts.error(player, ArenaCopy.commandNotInArena());
      return;
    }
    classic.carePackages().open(player);
  }

  private static int usage(CommandSender sender) {
    Texts.info(sender, ArenaCopy.commandUsage());
    return OK;
  }

  private int list(CommandSender sender) {
    for (var runner : arenas.all()) {
      var definition = runner.world().definition();
      var members = runner.members();
      var state =
          runner.running()
              ? ArenaCopy.commandListStateFighting()
              : members.isEmpty()
                  ? ArenaCopy.commandListStateOpen()
                  : ArenaCopy.commandListStateGathering();
      Texts.info(
          sender,
          ArenaCopy.commandListRow(definition.id(), definition.name(), state, members.size()));
    }
    return OK;
  }

  private int top(CommandSender sender, String arena) {
    if (arenas.byId(arena).isEmpty()) {
      Texts.error(sender, ArenaCopy.commandUnknownArena(arena));
      return OK;
    }
    context.onMain(
        leaderboard.top(arena, TOP_ROWS),
        standings -> {
          if (standings.isEmpty()) {
            Texts.info(sender, ArenaCopy.commandTopEmpty(arena));
            return;
          }
          Texts.info(sender, ArenaCopy.commandTopHeader(arena));
          for (var i = 0; i < standings.size(); i++) {
            var standing = standings.get(i);
            sender.sendMessage(
                MiniCopy.render(
                    ArenaCopy.richTopRow(),
                    MiniCopy.text("rank", i + 1),
                    MiniCopy.text("name", standing.name()),
                    MiniCopy.text("wave", standing.wave())));
          }
        },
        "read the arena leaderboard");
    return OK;
  }

  /** Prints the player's position, and the block they look at, as YAML for arena files. */
  private static void here(Player player) {
    var location = Places.at(player);
    var spot = Places.spot(location);
    Texts.info(player, ArenaCopy.adminHereWorld(location.getWorld().getName()));
    Texts.info(player, copyable(ArenaCopy.adminHereSpotLabel(), spot.describe()));
    Texts.info(
        player,
        copyable(
            ArenaCopy.adminHerePointLabel(),
            "{x: " + spot.x() + ", y: " + spot.y() + ", z: " + spot.z() + "}"));
    Texts.info(
        player,
        copyable(ArenaCopy.adminHereStandingLabel(), Places.pos(location.getBlock()).describe()));
    var target = player.getTargetBlockExact(TARGET_REACH);
    if (target != null) {
      Texts.info(
          player,
          copyable(
              ArenaCopy.adminHereLookingLabel(target.getType().name().toLowerCase(Locale.ROOT)),
              Places.pos(target).describe()));
    }
  }

  private static Component copyable(String label, String yaml) {
    return Component.text(label)
        .append(
            Component.text(yaml, NamedTextColor.WHITE)
                .clickEvent(ClickEvent.copyToClipboard(yaml)));
  }

  private void start(CommandSender sender, ArenaRunner runner) {
    runner
        .handle(new GameEvent.ForceStart(context.time().instant()))
        .ifPresentOrElse(
            error -> Texts.error(sender, error),
            () -> Texts.info(sender, ArenaCopy.adminStarted(runner.id())));
  }

  private void stop(CommandSender sender, ArenaRunner runner) {
    runner.handle(new GameEvent.Stop());
    Texts.info(sender, ArenaCopy.adminStopped(runner.id()));
  }

  private static Predicate<CommandSourceStack> permission(String permission) {
    return source -> source.getSender().hasPermission(permission);
  }

  private static int asPlayer(CommandContext<CommandSourceStack> context, Consumer<Player> action) {
    if (context.getSource().getSender() instanceof Player player) {
      action.accept(player);
      return OK;
    }
    Texts.error(context.getSource().getSender(), ArenaCopy.commandPlayersOnly());
    return 0;
  }

  private static SuggestionProvider<CommandSourceStack> suggest(
      Supplier<Collection<String>> options) {
    return (context, builder) -> {
      var typed = builder.getRemaining().toLowerCase(Locale.ROOT);
      options.get().stream().filter(option -> option.startsWith(typed)).forEach(builder::suggest);
      return builder.buildFuture();
    };
  }
}
