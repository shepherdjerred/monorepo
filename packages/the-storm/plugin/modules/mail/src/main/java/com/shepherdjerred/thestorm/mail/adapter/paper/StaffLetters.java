package com.shepherdjerred.thestorm.mail.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;

/**
 * Letters staff send as the server, from the game or the console. The recipient sees only the
 * server's name; the log records who wrote it.
 */
final class StaffLetters {
  static final String PERMISSION = "thestorm.chat.staff";

  private final ModuleContext context;
  private final Letters letters;
  private final Letters.Limits limits;

  StaffLetters(ModuleContext context, Letters letters, Letters.Limits limits) {
    this.context = context;
    this.letters = letters;
    this.limits = limits;
  }

  void send(CommandSender staff, String name, String text) {
    finish(
        staff,
        context.services().require(PlayerDirectory.class).byName(name),
        known ->
            known.ifPresentOrElse(
                recipient -> send(staff, recipient, text),
                () -> staff.sendMessage(Component.text(MailCopy.letterUnknownPlayer()))));
  }

  private void send(CommandSender staff, KnownPlayer recipient, String text) {
    finish(
        staff,
        context
            .services()
            .require(ManagedGameplay.class)
            .enabled(ManagedGameplay.LETTERS, recipient.uuid()),
        enabled -> {
          if (enabled) {
            post(staff, recipient, text);
          } else {
            staff.sendMessage(Component.text(MailCopy.letterRecipientDisabled()));
          }
        });
  }

  private void post(CommandSender staff, KnownPlayer recipient, String text) {
    var letter =
        new Letters.Letter(
            LetterIds.next(context.random()),
            Letters.SERVER,
            MailCopy.letterServerSender(),
            recipient.uuid(),
            text,
            context.time().instant(),
            false);
    finish(
        staff,
        letters.post(letter, limits),
        result -> {
          switch (result) {
            case Result.Err<UUID, String>(var error) -> staff.sendMessage(Component.text(error));
            case Result.Ok<UUID, String> _ -> {
              context
                  .logger()
                  .info(
                      "staff-letter-sent letterId={} recipient={} recipientId={} by={}",
                      letter.id(),
                      recipient.lastName(),
                      recipient.uuid(),
                      staff.getName());
              staff.sendMessage(Component.text(MailCopy.letterStaffSent(recipient.lastName())));
              var online = context.plugin().getServer().getPlayer(recipient.uuid());
              if (online != null) {
                online.sendMessage(
                    LetterCommands.opensInbox(MailCopy.letterArrived(letter.senderName())));
              }
            }
          }
        });
  }

  private <T> void finish(CommandSender staff, CompletableFuture<T> future, Consumer<T> success) {
    var _ =
        future.whenCompleteAsync(
            (value, failure) -> {
              if (failure == null) {
                success.accept(value);
                return;
              }
              context.logger().error("Staff letter from {} failed", staff.getName(), failure);
              staff.sendMessage(Component.text(MailCopy.letterRequestFailed()));
            },
            context.scheduler().mainThread());
  }
}
