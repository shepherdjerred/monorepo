package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.chat.app.ChannelStatus;
import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.GlobalChatHub;
import com.shepherdjerred.thestorm.chat.app.OutgoingLine;
import com.shepherdjerred.thestorm.chat.domain.ChannelAccess;
import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.chat.domain.ChatProfile;
import com.shepherdjerred.thestorm.chat.domain.ProfileError;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.safety.ContentPublication;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** The chat commands: channel switches and one-shots, ignores, channel visibility. */
public final class ChatCommands {

  private static final String MESSAGE = "message";
  private static final String PLAYER = "player";
  private static final String CHANNEL = "channel";

  private final ChatService service;
  private final GlobalChatHub hub;
  private final PaperChatOutput output;
  private final Directory directory;

  /**
   * Where {@code /ignore} finds a player who is not online.
   *
   * @param server the server, for online players and operator status
   * @param players everyone who has joined, by name
   * @param mainThread where directory lookups complete
   * @param logger where a failed lookup is reported
   */
  public record Directory(
      Server server, PlayerDirectory players, Executor mainThread, ComponentLogger logger) {}

  public ChatCommands(
      ChatService service, GlobalChatHub hub, PaperChatOutput output, Directory directory) {
    this.service = service;
    this.hub = hub;
    this.output = output;
    this.directory = directory;
  }

  /**
   * Registers every command on {@code commands}; staff moderation lives in {@link MuteCommands}.
   */
  public void register(Commands commands) {
    for (var channel : ChannelKey.values()) {
      // Every label is its own command: Paper lets a label replace an existing command, but not
      // an alias.
      for (var label : labels(channel)) {
        commands.register(
            channelCommand(label, channel),
            "Talk in " + channel.displayName() + " chat, or send one message there");
      }
    }
    commands.register(
        emoteCommand(), "Act something out in your channel", List.of("action", "emote"));
    commands.register(
        ignoreCommand(),
        "Ignore a player's chat, messages and requests, or list who you ignore",
        List.of("block"));
    commands.register(ignoreListCommand(), "List the players you ignore");
    commands.register(unignoreCommand(), "Stop ignoring a player", List.of("unblock"));
    commands.register(
        channelsCommand(),
        "List chat channels, or hide and show them",
        List.of("ch", "channel", "chat"));
  }

  /** The main command that switches to {@code channel}. */
  static String label(ChannelKey channel) {
    return labels(channel).getFirst();
  }

  /**
   * Every command that switches to {@code channel}, or for a channel that cannot be focused sends
   * one message there; {@code /w} is whisper, so War is /war.
   */
  static List<String> labels(ChannelKey channel) {
    return switch (channel) {
      case GLOBAL -> List.of("g", "global");
      case WAR -> List.of("war", "wc");
      case STAFF -> List.of("sc", "staffchat", "ac", "adminchat");
      case TOWN -> List.of("tc", "townchat");
      case TEAM -> List.of("t");
      case DEAD -> List.of("dead");
    };
  }

  private LiteralCommandNode<CommandSourceStack> emoteCommand() {
    return Commands.literal("me")
        .requires(source -> service.ready() && isPlayer(source))
        .then(
            Commands.argument(MESSAGE, StringArgumentType.greedyString())
                .executes(context ->
                    emote(player(context), StringArgumentType.getString(context, MESSAGE))))
        .build();
  }

  private int emote(Player player, String action) {
    var command = ContentPublication.commandContext(player.getUniqueId());
    switch (service.prepareEmote(Speakers.of(player), action)) {
      case Result.Ok<OutgoingLine, List<ChatDenial>>(var line) -> {
        command.ifPresent(ContentPublication.CommandContext::markDelivered);
        output.deliver(line);
        Feedback.noticeCalmed(player, line.message(), service.capsNotice());
      }
      case Result.Err<OutgoingLine, List<ChatDenial>>(var denials) -> {
        command.ifPresent(ContentPublication.CommandContext::markRejected);
        player.sendMessage(Feedback.denials(denials));
      }
    }
    return Command.SINGLE_SUCCESS;
  }

  private LiteralCommandNode<CommandSourceStack> channelCommand(String label, ChannelKey channel) {
    return Commands.literal(label)
        .requires(source ->
            service.ready()
                && source.getSender() instanceof Player player
                && (channel != ChannelKey.STAFF || Speakers.isStaff(player)))
        .executes(context ->
            channel.focusable()
                ? focus(player(context), channel)
                : usage(player(context), label, channel))
        .then(
            Commands.argument(MESSAGE, StringArgumentType.greedyString())
                .executes(context ->
                    say(player(context), channel, StringArgumentType.getString(context, MESSAGE))))
        .build();
  }

  private LiteralCommandNode<CommandSourceStack> ignoreCommand() {
    return Commands.literal("ignore")
        .requires(source -> service.ready() && isPlayer(source))
        .executes(context -> listIgnored(player(context)))
        .then(
            Commands.argument(PLAYER, StringArgumentType.word())
                .suggests(this::suggestOnline)
                .executes(context ->
                    ignore(player(context), StringArgumentType.getString(context, PLAYER))))
        .build();
  }

  private LiteralCommandNode<CommandSourceStack> ignoreListCommand() {
    return Commands.literal("ignorelist")
        .requires(source -> service.ready() && isPlayer(source))
        .executes(context -> listIgnored(player(context)))
        .build();
  }

  private LiteralCommandNode<CommandSourceStack> unignoreCommand() {
    return Commands.literal("unignore")
        .requires(source -> service.ready() && isPlayer(source))
        .then(
            Commands.argument(PLAYER, StringArgumentType.word())
                .suggests(this::suggestIgnored)
                .executes(context ->
                    unignore(player(context), StringArgumentType.getString(context, PLAYER))))
        .build();
  }

  private LiteralCommandNode<CommandSourceStack> channelsCommand() {
    return Commands.literal("channels")
        .requires(source -> service.ready() && isPlayer(source))
        .executes(context -> listChannels(player(context)))
        .then(
            Commands.literal("hide")
                .then(
                    Commands.argument(CHANNEL, StringArgumentType.word())
                        .suggests(ChatCommands::suggestChannels)
                        .executes(context -> setHidden(context, true))))
        .then(
            Commands.literal("show")
                .then(
                    Commands.argument(CHANNEL, StringArgumentType.word())
                        .suggests(ChatCommands::suggestChannels)
                        .executes(context -> setHidden(context, false))))
        .build();
  }

  private int focus(Player player, ChannelKey channel) {
    switch (service.focus(Speakers.of(player), channel)) {
      case Result.Ok<ChatProfile, ChatDenial> _ ->
          player.sendMessage(
              Feedback.success("You are now talking in " + channel.displayName() + " chat."));
      case Result.Err<ChatProfile, ChatDenial>(var denial) ->
          player.sendMessage(Feedback.error(Feedback.describe(denial)));
    }
    return Command.SINGLE_SUCCESS;
  }

  /** A channel that cannot be focused is only reached one message at a time. */
  private static int usage(Player player, String label, ChannelKey channel) {
    player.sendMessage(
        Feedback.info(
            "Send a message to " + channel.displayName() + " chat with /" + label + " <message>."));
    return Command.SINGLE_SUCCESS;
  }

  private int say(Player player, ChannelKey channel, String message) {
    var command = ContentPublication.commandContext(player.getUniqueId());
    var routed = service.route(player.getUniqueId(), channel, message, true);
    switch (service.prepare(Speakers.of(player), routed.channel().key(), routed.text())) {
      case Result.Ok<OutgoingLine, List<ChatDenial>>(var prepared) -> {
        var line = command.map(ctx -> prepared.withPublication(ctx.publication())).orElse(prepared);
        command.ifPresent(ContentPublication.CommandContext::markDelivered);
        output.deliver(line);
        hub.published(line);
        service.delivered(line);
        Feedback.noticeCalmed(player, line.message(), service.capsNotice());
      }
      case Result.Err<OutgoingLine, List<ChatDenial>>(var denials) -> {
        command.ifPresent(ContentPublication.CommandContext::markRejected);
        player.sendMessage(Feedback.denials(denials));
      }
    }
    return Command.SINGLE_SUCCESS;
  }

  private int listIgnored(Player player) {
    var names = service.profile(player.getUniqueId()).ignored().values().stream().sorted().toList();
    player.sendMessage(
        names.isEmpty()
            ? Feedback.info("You are not ignoring anyone.")
            : Feedback.info("You ignore: " + String.join(", ", names)));
    return Command.SINGLE_SUCCESS;
  }

  /**
   * Ignores the player called {@code name}: someone online by account name or nickname, otherwise
   * anyone who has joined before, looked up off the main thread.
   */
  private int ignore(Player player, String name) {
    var online = PlayerHandles.online(directory.server(), name);
    if (online.isPresent()) {
      var target = online.orElseThrow();
      ignore(
          player,
          new ChatProfile.IgnoreTarget(
              target.getUniqueId(), target.getName(), Speakers.isStaff(target)));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        directory
            .players()
            .byName(name)
            .whenCompleteAsync(
                (known, failure) -> {
                  if (failure != null) {
                    directory.logger().error("Looking up {} for /ignore failed", name, failure);
                    player.sendMessage(
                        Feedback.error("Could not look up " + name + "; try again."));
                    return;
                  }
                  if (!player.isOnline()) {
                    return;
                  }
                  known.ifPresentOrElse(
                      found -> ignore(player, offlineTarget(found)),
                      () ->
                          player.sendMessage(
                              Feedback.error(
                                  "Nobody named " + name + " has played on The Storm.")));
                },
                directory.mainThread());
    return Command.SINGLE_SUCCESS;
  }

  /**
   * A player found in the directory. They may have come online since the lookup started; otherwise
   * their permissions are not loaded, so operator status decides whether they are staff. Every
   * delivery check skips staff senders as well, so an ignore on staff never takes effect.
   */
  private ChatProfile.IgnoreTarget offlineTarget(KnownPlayer known) {
    var online = directory.server().getPlayer(known.uuid());
    if (online != null) {
      return new ChatProfile.IgnoreTarget(known.uuid(), online.getName(), Speakers.isStaff(online));
    }
    return new ChatProfile.IgnoreTarget(
        known.uuid(), known.lastName(), directory.server().getOfflinePlayer(known.uuid()).isOp());
  }

  private void ignore(Player player, ChatProfile.IgnoreTarget target) {
    reply(
        player,
        service.ignore(player.getUniqueId(), target),
        "You no longer see messages or requests from " + target.name() + ".");
  }

  private int unignore(Player player, String name) {
    var target = service.profile(player.getUniqueId()).ignoredNamed(name);
    if (target.isEmpty()) {
      player.sendMessage(Feedback.error("You do not ignore anyone called " + name + "."));
      return Command.SINGLE_SUCCESS;
    }
    reply(
        player,
        service.unignore(player.getUniqueId(), target.get()),
        "You see messages from " + name + " again.");
    return Command.SINGLE_SUCCESS;
  }

  private int listChannels(Player player) {
    var lines =
        service.channels(Speakers.of(player)).stream()
            .filter(status -> status.access() != ChannelAccess.NO_PERMISSION)
            .map(ChatCommands::describe)
            .toList();
    player.sendMessage(
        Component.join(
            JoinConfiguration.newlines(),
            Feedback.info("Channels (/channels hide|show <channel>):"),
            Component.join(JoinConfiguration.newlines(), lines)));
    return Command.SINGLE_SUCCESS;
  }

  private int setHidden(CommandContext<CommandSourceStack> context, boolean hidden) {
    var player = player(context);
    var id = StringArgumentType.getString(context, CHANNEL);
    var channel = ChannelKey.fromId(id);
    if (channel.isEmpty()) {
      player.sendMessage(Feedback.error("There is no channel called " + id + "."));
      return Command.SINGLE_SUCCESS;
    }
    var key = channel.get();
    if (hidden) {
      reply(
          player, service.hide(player.getUniqueId(), key), key.displayName() + " chat is hidden.");
    } else {
      reply(
          player,
          service.show(player.getUniqueId(), key),
          key.displayName() + " chat is shown again.");
    }
    return Command.SINGLE_SUCCESS;
  }

  private static Component describe(ChannelStatus status) {
    var channel = status.channel();
    return Component.text(
        " "
            + channel.displayName()
            + " (/"
            + label(channel)
            + ", "
            + channel.id()
            + "): "
            + state(status));
  }

  private static String state(ChannelStatus status) {
    if (status.focused()) {
      return "talking here";
    }
    if (status.hidden()) {
      return "hidden";
    }
    return status.access() == ChannelAccess.GRANTED
        ? "listening"
        : Feedback.describe(status.channel(), status.access());
  }

  private static void reply(
      Player player, Result<ChatProfile, ProfileError> result, String onSuccess) {
    switch (result) {
      case Result.Ok<ChatProfile, ProfileError> _ ->
          player.sendMessage(Feedback.success(onSuccess));
      case Result.Err<ChatProfile, ProfileError>(var error) ->
          player.sendMessage(Feedback.error(Feedback.describe(error)));
    }
  }

  private CompletableFuture<Suggestions> suggestIgnored(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    if (context.getSource().getSender() instanceof Player player) {
      service.profile(player.getUniqueId()).ignored().values().stream()
          .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(builder.getRemainingLowerCase()))
          .forEach(builder::suggest);
    }
    return builder.buildFuture();
  }

  private CompletableFuture<Suggestions> suggestOnline(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var sender = context.getSource().getSender();
    for (var online : directory.server().getOnlinePlayers()) {
      if (!online.equals(sender)
          && PlayerVisibility.visibleTo(sender, online)
          && online
              .getName()
              .toLowerCase(Locale.ROOT)
              .startsWith(builder.getRemainingLowerCase())) {
        builder.suggest(online.getName());
      }
    }
    return builder.buildFuture();
  }

  private static CompletableFuture<Suggestions> suggestChannels(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    Arrays.stream(ChannelKey.values())
        .map(ChannelKey::id)
        .filter(id -> id.startsWith(builder.getRemainingLowerCase()))
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  private static boolean isPlayer(CommandSourceStack source) {
    return source.getSender() instanceof Player;
  }

  private static Player player(CommandContext<CommandSourceStack> context) {
    if (context.getSource().getSender() instanceof Player player) {
      return player;
    }
    throw new IllegalStateException("chat commands are registered for players only");
  }
}
