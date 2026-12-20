package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.Correspondent;
import com.shepherdjerred.thestorm.chat.app.PrivateLine;
import com.shepherdjerred.thestorm.chat.domain.ChatCopy;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.safety.ContentPublication;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.Optional;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/**
 * Private messages: {@code /msg <player> <message>} (also {@code /tell}, {@code /whisper} and
 * {@code /w}) and {@code /r <message>}. They replace the vanilla commands and follow chat's rules:
 * mutes, ignores, the caps, repeat and length limits, and escaping.
 */
public final class PrivateCommands {

  /** The message command; each of its catalog labels replaces the vanilla command of that name. */
  static final String MESSAGE_COMMAND = "msg";

  private static final String PLAYER = "player";
  private static final String MESSAGE = "message";

  private final ChatService service;
  private final PaperChatOutput output;
  private final Server server;
  private final HostPresence hostPresence;
  private final RecipientSuggestions recipients;

  public PrivateCommands(ChatService service, PaperChatOutput output, Server server) {
    this(
        service,
        output,
        server,
        new RecipientSuggestions(
            server, new HostPresence(), new PlayerNameSuggestions(server, Optional.empty())));
  }

  public PrivateCommands(
      ChatService service, PaperChatOutput output, Server server, RecipientSuggestions recipients) {
    this.service = service;
    this.output = output;
    this.server = server;
    this.hostPresence = recipients.hosts();
    this.recipients = recipients;
  }

  /** Registers {@code /msg}, its other labels, and {@code /r}. */
  public void register(CommandRegistrar commands) {
    // Separate commands, not aliases: Paper lets a label replace a vanilla command, not an alias.
    commands.registerEachLabel(MESSAGE_COMMAND, this::messageCommand);
    commands.register(replyCommand());
  }

  private LiteralCommandNode<CommandSourceStack> messageCommand(String label) {
    return Commands.literal(label)
        .requires(source -> service.ready() && source.getSender() instanceof Player)
        .then(
            Commands.argument(PLAYER, StringArgumentType.word())
                .suggests((context, builder) ->
                    recipients.suggest(context.getSource().getSender(), builder))
                .then(
                    Commands.argument(MESSAGE, StringArgumentType.greedyString())
                        .executes(context -> {
                          var sender = sender(context);
                          var name = StringArgumentType.getString(context, PLAYER);
                          var text = StringArgumentType.getString(context, MESSAGE);
                          var recipient = PlayerHandles.online(server, name).orElse(null);
                          if (recipient != null) {
                            return send(sender, recipient, text);
                          }
                          var virtualHost =
                              hostPresence
                                  .active()
                                  .filter(host -> host.name().equalsIgnoreCase(name))
                                  .orElse(null);
                          if (virtualHost != null) {
                            return sendToVirtualHost(sender, virtualHost, text);
                          }
                          rejectPublication(sender);
                          sender.sendMessage(Feedback.error(ChatCopy.privatePlayerOffline(name)));
                          return Command.SINGLE_SUCCESS;
                        })))
        .build();
  }

  private LiteralCommandNode<CommandSourceStack> replyCommand() {
    return Commands.literal("r")
        .requires(source -> service.ready() && source.getSender() instanceof Player)
        .then(
            Commands.argument(MESSAGE, StringArgumentType.greedyString())
                .executes(context ->
                    reply(sender(context), StringArgumentType.getString(context, MESSAGE))))
        .build();
  }

  private int reply(Player sender, String message) {
    var target = service.replyTarget(sender.getUniqueId());
    if (target.isEmpty()) {
      rejectPublication(sender);
      sender.sendMessage(Feedback.error(ChatCopy.privateNoReplyTarget()));
      return Command.SINGLE_SUCCESS;
    }
    var recipient = server.getPlayer(target.get().id());
    if (recipient != null) {
      return send(sender, recipient, message);
    }
    var virtualHost =
        hostPresence.active().filter(host -> host.uuid().equals(target.get().id())).orElse(null);
    if (virtualHost != null) {
      return sendToVirtualHost(sender, virtualHost, message);
    }
    rejectPublication(sender);
    sender.sendMessage(Feedback.error(ChatCopy.privatePlayerOffline(target.get().name())));
    return Command.SINGLE_SUCCESS;
  }

  private int sendToVirtualHost(Player sender, HostPresence.Identity host, String message) {
    var to = new Correspondent(host.uuid(), host.name());
    switch (service.preparePrivate(Speakers.of(sender), to, message)) {
      case Result.Ok<PrivateLine, List<ChatDenial>>(var line) -> {
        ContentPublication.commandContext(sender.getUniqueId())
            .ifPresent(ContentPublication.CommandContext::markDelivered);
        output.deliverPrivateToVirtualHost(line, sender);
        hostPresence.deliverPrivateMessage(
            new HostPresence.PrivateMessage(
                sender.getUniqueId(), sender.getName(), line.message().text()));
        Feedback.noticeCalmed(sender, line.message(), service.capsNotice());
      }
      case Result.Err<PrivateLine, List<ChatDenial>>(var denials) -> {
        rejectPublication(sender);
        sender.sendMessage(Feedback.denials(denials));
      }
    }
    return Command.SINGLE_SUCCESS;
  }

  private int send(Player sender, Player recipient, String message) {
    if (!com.shepherdjerred.thestorm.core.players.PlayerVisibility.visibleTo(sender, recipient)) {
      rejectPublication(sender);
      sender.sendMessage(Feedback.error(ChatCopy.errorPlayerNotOnline()));
      return Command.SINGLE_SUCCESS;
    }
    var to = new Correspondent(recipient.getUniqueId(), recipient.getName());
    switch (service.preparePrivate(Speakers.of(sender), to, message)) {
      case Result.Ok<PrivateLine, List<ChatDenial>>(var line) -> {
        ContentPublication.commandContext(sender.getUniqueId())
            .ifPresent(ContentPublication.CommandContext::markDelivered);
        output.deliverPrivate(line, sender, recipient);
        Feedback.noticeCalmed(sender, line.message(), service.capsNotice());
      }
      case Result.Err<PrivateLine, List<ChatDenial>>(var denials) -> {
        rejectPublication(sender);
        sender.sendMessage(Feedback.denials(denials));
      }
    }
    return Command.SINGLE_SUCCESS;
  }

  private static void rejectPublication(Player sender) {
    ContentPublication.commandContext(sender.getUniqueId())
        .ifPresent(ContentPublication.CommandContext::markRejected);
  }

  private static Player sender(CommandContext<CommandSourceStack> context) {
    if (context.getSource().getSender() instanceof Player player) {
      return player;
    }
    throw new IllegalStateException("private messages are registered for players only");
  }
}
