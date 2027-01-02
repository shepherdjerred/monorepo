package com.shepherdjerred.thestorm.mail.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.chat.app.MessagingPolicy;
import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.inventory.Book;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;

/** Player-authored text letters, read as books without issuing inventory items. */
public final class LetterCommands {
  private final ModuleContext context;
  private final Letters letters;
  private final Letters.Limits limits;
  private final MainThreadCallbacks callbacks;
  private final FriendLetters friendLetters;
  private final StaffLetters staffLetters;

  public LetterCommands(ModuleContext context, Letters letters) {
    this.context = context;
    this.letters = letters;
    var settings = context.services().require(ExpansionSettings.class);
    limits =
        new Letters.Limits(
            settings.letterLength(), settings.letterIntervalSeconds(), settings.inboxLimit());
    callbacks = new MainThreadCallbacks(context);
    friendLetters = new FriendLetters(context, letters, limits, callbacks);
    staffLetters = new StaffLetters(context, letters, limits);
  }

  public void decorate(LiteralArgumentBuilder<CommandSourceStack> root) {
    root.then(
        forPlayers("send")
            .then(
                argument("player", word())
                    .suggests(knownPlayers())
                    .then(
                        argument("text", greedyString())
                            .executes(command -> {
                              var actor = (Player) command.getSource().getSender();
                              gated(
                                  actor,
                                  () ->
                                      resolve(
                                          actor,
                                          command.getArgument("player", String.class),
                                          command.getArgument("text", String.class)));
                              return 1;
                            }))));
    root.then(
        forPlayers("friends")
            .then(
                argument("text", greedyString())
                    .executes(command -> {
                      var actor = (Player) command.getSource().getSender();
                      gated(
                          actor,
                          () ->
                              friendLetters.send(actor, command.getArgument("text", String.class)));
                      return 1;
                    })));
    for (var action : java.util.List.of("read", "delete", "reply")) {
      var node =
          forPlayers(action)
              .then(
                  argument("id", word())
                      .executes(command -> {
                        var actor = (Player) command.getSource().getSender();
                        gated(
                            actor,
                            () -> open(actor, action, command.getArgument("id", String.class)));
                        return 1;
                      }));
      if ("reply".equals(action))
        node =
            forPlayers(action)
                .then(
                    argument("id", word())
                        .then(
                            argument("text", greedyString())
                                .executes(command -> {
                                  var actor = (Player) command.getSource().getSender();
                                  gated(
                                      actor,
                                      () ->
                                          reply(
                                              actor,
                                              command.getArgument("id", String.class),
                                              command.getArgument("text", String.class)));
                                  return 1;
                                })));
      root.then(node);
    }
    root.then(
        literal("staff")
            .requires(source -> source.getSender().hasPermission(StaffLetters.PERMISSION))
            .then(
                argument("player", word())
                    .suggests(knownPlayers())
                    .then(
                        argument("text", greedyString())
                            .executes(command -> {
                              staffLetters.send(
                                  command.getSource().getSender(),
                                  command.getArgument("player", String.class),
                                  command.getArgument("text", String.class));
                              return 1;
                            }))));
  }

  /** A subcommand about the sender's own mailbox, so the console cannot run it. */
  private static LiteralArgumentBuilder<CommandSourceStack> forPlayers(String name) {
    return literal(name).requires(source -> source.getSender() instanceof Player);
  }

  private SuggestionProvider<CommandSourceStack> knownPlayers() {
    return new PlayerNameSuggestions(
            context.plugin().getServer(),
            context.services().find(Friends.class),
            Optional.of(context.services().require(PlayerDirectory.class)))
        .provider(PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS);
  }

  public void list(Player player) {
    gated(
        player,
        false,
        () ->
            complete(
                player,
                letters.inbox(player.getUniqueId()),
                inbox -> {
                  inbox.forEach(letter -> player.sendMessage(entry(letter)));
                  if (inbox.isEmpty()) player.sendMessage(Component.text(MailCopy.letterEmpty()));
                }));
  }

  /** A letter's line in the inbox: unread ones stand out, and the button looks clickable. */
  static Component entry(Letters.Letter letter) {
    var line =
        letter.read()
            ? Component.text(
                MailCopy.letterEntryRead(letter.senderName(), letter.sentAt()), NamedTextColor.GRAY)
            : Component.text(
                MailCopy.letterEntryUnread(letter.senderName(), letter.sentAt()),
                NamedTextColor.YELLOW);
    var button =
        Component.text(MailCopy.letterReadButton(), NamedTextColor.GREEN, TextDecoration.BOLD)
            .clickEvent(ClickEvent.runCommand("/mail read " + letter.id()))
            .hoverEvent(
                HoverEvent.showText(Component.text(MailCopy.letterReadHover(letter.senderName()))));
    return Component.text().append(line).append(button).build();
  }

  /** {@code text} as a line that opens the inbox when clicked. */
  static Component opensInbox(String text) {
    return HouseStyle.info(MailCopy.noticeLabel(), Component.text(text))
        .clickEvent(ClickEvent.runCommand("/mail"))
        .hoverEvent(HoverEvent.showText(Component.text(MailCopy.letterInboxHover())));
  }

  public void unread(Player player) {
    gated(
        player,
        false,
        () ->
            complete(
                player,
                letters.inbox(player.getUniqueId()),
                inbox -> {
                  var count = inbox.stream().filter(letter -> !letter.read()).count();
                  if (count > 0) player.sendMessage(opensInbox(MailCopy.letterUnreadNotice(count)));
                }));
  }

  private void resolve(Player actor, String name, String text) {
    complete(
        actor,
        context.services().require(PlayerDirectory.class).byName(name),
        known -> {
          if (known.isEmpty()) {
            actor.sendMessage(Component.text(MailCopy.letterUnknownPlayer()));
            return;
          }
          send(actor, known.orElseThrow().uuid(), text);
        });
  }

  private void send(Player actor, UUID recipient, String text) {
    var gameplay = context.services().require(ManagedGameplay.class);
    complete(
        actor,
        gameplay.enabled(ManagedGameplay.LETTERS, recipient),
        lettersEnabled -> {
          if (!lettersEnabled) {
            actor.sendMessage(Component.text(MailCopy.letterRecipientDisabled()));
            return;
          }
          complete(
              actor,
              gameplay.enabled(ManagedGameplay.IDENTITY, recipient),
              identityEnabled -> send(actor, recipient, text, identityEnabled));
        });
  }

  private void send(Player actor, UUID recipient, String text, boolean recipientIdentityEnabled) {
    var policy =
        context
            .services()
            .require(MessagingPolicy.class)
            .letter(
                new MessagingPolicy.Attempt(
                    actor.getUniqueId(),
                    actor.getName(),
                    actor.hasPermission("thestorm.chat.staff"),
                    actor.hasPermission("thestorm.chat.bypass"),
                    recipient,
                    text,
                    new MessagingPolicy.LetterPolicy(
                        limits.maxLength(), recipientIdentityEnabled)));
    switch (policy) {
      case Result.Err<String, String>(var error) -> actor.sendMessage(Component.text(error));
      case Result.Ok<String, String>(var accepted) -> {
        var id = LetterIds.next(context.random());
        var letter =
            new Letters.Letter(
                id,
                actor.getUniqueId(),
                actor.getName(),
                recipient,
                accepted,
                context.time().instant(),
                false);
        committed(
            actor,
            letters.send(letter, limits),
            result -> {
              switch (result) {
                case Result.Err<UUID, String>(var error) ->
                    actor.sendMessage(Component.text(error));
                case Result.Ok<UUID, String> _ -> {
                  context
                      .services()
                      .require(MessagingPolicy.class)
                      .delivered(letter.sender(), letter.text());
                  if (actor.isOnline()) actor.sendMessage(Component.text(MailCopy.letterSent()));
                  var online = context.plugin().getServer().getPlayer(recipient);
                  if (online != null)
                    online.sendMessage(opensInbox(MailCopy.letterArrived(letter.senderName())));
                }
              }
            });
      }
    }
  }

  private void open(Player actor, String action, String rawId) {
    var id = id(actor, rawId);
    if (id.isEmpty()) return;
    if ("delete".equals(action)) {
      complete(
          actor,
          letters.delete(actor.getUniqueId(), id.orElseThrow()),
          removed ->
              actor.sendMessage(
                  Component.text(removed ? MailCopy.letterDeleted() : MailCopy.letterNotFound())));
      return;
    }
    complete(
        actor,
        letters.read(actor.getUniqueId(), id.orElseThrow(), context.time().instant()),
        found -> {
          if (found.isEmpty()) {
            actor.sendMessage(Component.text(MailCopy.letterNotFound()));
            return;
          }
          var letter = found.orElseThrow();
          actor.openBook(
              Book.book(
                  Component.text(MailCopy.letterBookTitle()),
                  Component.text(letter.senderName()),
                  LetterPages.of(letter.text()).stream().<Component>map(Component::text).toList()));
        });
  }

  private void reply(Player actor, String rawId, String text) {
    var id = id(actor, rawId);
    if (id.isEmpty()) return;
    complete(
        actor,
        letters.find(actor.getUniqueId(), id.orElseThrow()),
        found -> {
          if (found.isEmpty()) actor.sendMessage(Component.text(MailCopy.letterNotFound()));
          else if (found.orElseThrow().sender().equals(Letters.SERVER))
            actor.sendMessage(Component.text(MailCopy.letterReplyServerDenied()));
          else send(actor, found.orElseThrow().sender(), text);
        });
  }

  private static Optional<UUID> id(Player player, String raw) {
    try {
      return Optional.of(UUID.fromString(raw));
    } catch (IllegalArgumentException invalid) {
      player.sendMessage(Component.text(MailCopy.letterInvalidId()));
      return Optional.empty();
    }
  }

  private void gated(Player player, Runnable action) {
    gated(player, true, action);
  }

  private void gated(Player player, boolean reportDisabled, Runnable action) {
    complete(
        player,
        context
            .services()
            .require(ManagedGameplay.class)
            .enabled(ManagedGameplay.LETTERS, player.getUniqueId()),
        enabled -> {
          if (enabled) action.run();
          else if (reportDisabled) player.sendMessage(Component.text(MailCopy.letterDisabled()));
        });
  }

  private <T> void complete(Player actor, CompletableFuture<T> future, Consumer<T> success) {
    callbacks.complete(actor, future, success);
  }

  private <T> void committed(Player actor, CompletableFuture<T> future, Consumer<T> success) {
    callbacks.committed(actor, future, success);
  }
}
