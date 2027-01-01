package com.shepherdjerred.thestorm.mail.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mail.app.ItemRestorations;
import com.shepherdjerred.thestorm.mail.app.MailItem;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

/** Staff copy one held item, including its complete Paper metadata, into reward mail. */
public final class RestoreCommands {
  private static final String PERMISSION = "thestorm.mail.restore";
  private final ModuleContext context;
  private final ItemRestorations restorations;

  public RestoreCommands(ModuleContext context, ItemRestorations restorations) {
    this.context = context;
    this.restorations = restorations;
  }

  public void registerPermission() {
    var manager = context.plugin().getServer().getPluginManager();
    if (manager.getPermission(PERMISSION) == null) {
      manager.addPermission(
          new Permission(PERMISSION, MailCopy.restorePermission(), PermissionDefault.OP));
    }
  }

  public void register(CommandRegistrar commands) {
    commands.register(node());
  }

  LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal("mailrestore")
        .requires(source ->
            source.getSender() instanceof Player player && player.hasPermission(PERMISSION))
        .then(
            Commands.argument("player", word())
                .then(
                    Commands.argument("key", word())
                        .then(
                            Commands.argument("reason", greedyString())
                                .executes(command ->
                                    queue(
                                        (Player) command.getSource().getSender(),
                                        getString(command, "player"),
                                        getString(command, "key"),
                                        getString(command, "reason"))))))
        .build();
  }

  private int queue(Player staff, String target, String key, String reason) {
    if (context.services().require(SealedWorlds.class).isSealed(staff.getWorld())) {
      staff.sendMessage(Component.text(MailCopy.restoreSealedWorld()));
      return 0;
    }
    if (!ItemRestorations.Ticket.valid(key, reason)) {
      staff.sendMessage(Component.text(MailCopy.restoreInvalidTicket()));
      return 0;
    }
    var stack = staff.getInventory().getItemInMainHand();
    if (stack.isEmpty() || stack.getAmount() != 1) {
      staff.sendMessage(Component.text(MailCopy.restoreHoldOne()));
      return 0;
    }
    var bytes = stack.serializeAsBytes();
    if (!MailItem.fits(bytes.length)) {
      staff.sendMessage(Component.text(MailCopy.restoreInvalidItem()));
      return 0;
    }
    var ticket = new ItemRestorations.Ticket(key, reason);
    var replacement =
        new ItemRestorations.Replacement(new MailItem(bytes), stack.getType().key().asString());
    var issuer = staff.getUniqueId();
    var messageId = LetterIds.next(context.random());
    var issuance = new ItemRestorations.Issuance(issuer, ticket, context.time().instant());
    var directory = context.services().require(PlayerDirectory.class);
    var id = parseId(target);
    var lookup = id.isPresent() ? directory.byId(id.get()) : directory.byName(target);
    var _ =
        lookup
            .thenCompose(known -> {
              if (known.isEmpty()) {
                return CompletableFuture.completedFuture(MailCopy.restoreUnknownPlayer());
              }
              var recipient = known.get();
              var request =
                  new ItemRestorations.Request(messageId, recipient.uuid(), issuance, replacement);
              return restorations
                  .queue(request)
                  .thenApply(result ->
                      result.fold(status -> response(status, recipient, ticket), error -> error));
            })
            .whenCompleteAsync(
                (message, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error("Item restoration {} by {} failed", key, issuer, failure);
                    staff.sendMessage(Component.text(MailCopy.restoreFailed()));
                  } else {
                    staff.sendMessage(Component.text(message));
                  }
                },
                context.scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  private static String response(
      ItemRestorations.Status status, KnownPlayer recipient, ItemRestorations.Ticket ticket) {
    return switch (status) {
      case QUEUED -> MailCopy.restoreQueued(recipient.lastName(), ticket.key());
      case ALREADY_QUEUED -> MailCopy.restoreAlreadyQueued(ticket.key());
      case ALREADY_CLAIMED -> MailCopy.restoreAlreadyClaimed(ticket.key());
    };
  }

  private static Optional<UUID> parseId(String target) {
    if (target.length() != 36) {
      return Optional.empty();
    }
    try {
      return Optional.of(UUID.fromString(target));
    } catch (IllegalArgumentException invalid) {
      return Optional.empty();
    }
  }
}
