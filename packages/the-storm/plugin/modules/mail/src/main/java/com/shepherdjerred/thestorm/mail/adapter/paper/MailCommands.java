package com.shepherdjerred.thestorm.mail.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.snapshot.DeliveryProof;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mail.app.Mail;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** Grants items and saves the delivery receipt in the same player-data save. */
public final class MailCommands implements Listener {
  private static final NamespacedKey RECEIPT =
      new NamespacedKey("thestorm", "mail_delivery_receipt");
  private final DeliveryProof proof;
  private final ModuleContext context;
  private final Mail mail;
  private final LetterCommands letters;
  private final SealedWorlds sealed;
  private final Set<UUID> busy = new HashSet<>();

  public MailCommands(
      ModuleContext context, Mail mail, LetterCommands letters, SealedWorlds sealed) {
    this.context = context;
    this.proof = DeliveryProof.paced(context);
    this.mail = mail;
    this.letters = letters;
    this.sealed = sealed;
  }

  /** Mail stays in the mailbox while the player is in a sealed world. */
  static boolean withholds(boolean worldSealed) {
    return worldSealed;
  }

  public void register(CommandRegistrar commands) {
    var root =
        Commands.literal("mail")
            .requires(source ->
                source.getSender() instanceof Player
                    || source.getSender().hasPermission(StaffLetters.PERMISSION))
            .executes(command -> {
              if (command.getSource().getSender() instanceof Player player) {
                return list(player);
              }
              command
                  .getSource()
                  .getSender()
                  .sendMessage(Component.text(MailCopy.letterStaffUsage()));
              return Command.SINGLE_SUCCESS;
            })
            .then(
                Commands.literal("claim")
                    .requires(source -> source.getSender() instanceof Player)
                    .then(
                        Commands.argument("id", word())
                            .then(
                                Commands.argument("option", word())
                                    .executes(command ->
                                        claim(
                                            (Player) command.getSource().getSender(),
                                            getString(command, "id"),
                                            getString(command, "option"))))));
    letters.decorate(root);
    commands.register(root.build());
  }

  private int list(Player player) {
    letters.list(player);
    var _ =
        mail.list(player.getUniqueId())
            .whenCompleteAsync(
                (messages, failure) -> {
                  if (failure != null) {
                    failed(player, failure);
                    return;
                  }
                  if (messages.isEmpty()) {
                    player.sendMessage(Component.text(MailCopy.rewardEmpty()));
                  }
                  for (var message : messages) {
                    player.sendMessage(
                        Component.text(MailCopy.rewardEntry(message.title(), message.id())));
                    var options =
                        message.selected().isEmpty()
                            ? String.join("|", message.options())
                            : message.selected();
                    player.sendMessage(
                        Component.text(
                            message.selected().isEmpty()
                                ? MailCopy.rewardClaimChoose(message.id(), options)
                                : MailCopy.rewardClaimRemaining(
                                    message.id(), options, message.remaining())));
                  }
                },
                context.scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  private boolean unavailable(Player player) {
    return player.isDead()
        || withholds(sealed.isSealed(player.getWorld()))
        || sealed.sessions().occupied(player.getUniqueId())
        || player.getGameMode() != org.bukkit.GameMode.SURVIVAL;
  }

  private int claim(Player player, String id, String option) {
    if (!proof.available()) {
      player.sendMessage(Component.text(MailCopy.claimReconnectRequired()));
      return Command.SINGLE_SUCCESS;
    }
    if (unavailable(player)) {
      player.sendMessage(Component.text(MailCopy.claimSealedWorld()));
      return Command.SINGLE_SUCCESS;
    }
    UUID message;
    try {
      message = UUID.fromString(id);
    } catch (IllegalArgumentException e) {
      player.sendMessage(Component.text(MailCopy.claimInvalidId()));
      return Command.SINGLE_SUCCESS;
    }
    if (receipt(player).isPresent()) {
      var _ =
          mail.selection(message, player.getUniqueId())
              .thenAcceptAsync(
                  selected -> {
                    var response =
                        selected
                            .filter(value -> !value.equals(option))
                            .map(MailCopy::claimAlreadyChose)
                            .orElseGet(MailCopy::claimReconnectRequired);
                    player.sendMessage(Component.text(response));
                  },
                  context.scheduler().mainThread())
              .whenCompleteAsync(
                  (ignored, failure) -> {
                    if (failure != null) {
                      failed(player, failure);
                    }
                  },
                  context.scheduler().mainThread());
      return Command.SINGLE_SUCCESS;
    }
    var revision = sealed.sessions().revision(player.getUniqueId());
    if (!busy.add(player.getUniqueId())) {
      player.sendMessage(Component.text(MailCopy.claimBusy()));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        CompletableFuture.<Void>completedFuture(null)
            .thenComposeAsync(
                ignored -> {
                  if (!player.isOnline()) {
                    return CompletableFuture.completedFuture(
                        Result.<Mail.Batch, String>err(MailCopy.claimPlayerLeft()));
                  }
                  var token = new UUID(context.random().nextLong(), context.random().nextLong());
                  return mail.reserve(
                      new Mail.Claim(
                          message, player.getUniqueId(), option, capacity(player), token));
                },
                context.scheduler().mainThread())
            .thenComposeAsync(
                result -> {
                  return switch (result) {
                    case Result.Err<Mail.Batch, String>(var reason) -> {
                      player.sendMessage(Component.text(reason));
                      yield CompletableFuture.completedFuture(null);
                    }
                    case Result.Ok<Mail.Batch, String>(var batch) ->
                        deliver(player, batch, revision);
                  };
                },
                context.scheduler().mainThread())
            .whenCompleteAsync(
                (ignored, failure) -> {
                  busy.remove(player.getUniqueId());
                  if (failure != null) {
                    failed(player, failure);
                  }
                },
                context.scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  private CompletableFuture<Void> deliver(Player player, Mail.Batch batch, long revision) {
    // A mode may have taken ownership while the reservation was being written.
    if (player.isOnline()
        && (unavailable(player) || sealed.sessions().revision(player.getUniqueId()) != revision)) {
      player.sendMessage(Component.text(MailCopy.claimSealedWorld()));
      return CompletableFuture.completedFuture(null);
    }
    if (!player.isOnline() || capacity(player) < batch.items().size()) {
      player.sendMessage(Component.text(MailCopy.claimInventoryFullRetry()));
      return CompletableFuture.completedFuture(null);
    }
    var stacks =
        batch.items().stream().map(item -> ItemStack.deserializeBytes(item.bytes())).toList();
    if (stacks.stream()
        .anyMatch(stack -> stack.isEmpty() || stack.getAmount() > stack.getMaxStackSize())) {
      throw new IllegalStateException("mail contains an invalid item stack");
    }
    for (var stack : stacks) {
      var slot = player.getInventory().firstEmpty();
      if (slot < 0 || slot >= 36) {
        throw new IllegalStateException("inventory capacity changed during mail handoff");
      }
      player.getInventory().setItem(slot, stack);
    }
    player
        .getPersistentDataContainer()
        .set(RECEIPT, PersistentDataType.STRING, batch.token().toString());
    // Persist the receipt with the delivered inventory before players can move the items out of
    // player data. If a crash interrupts the later mailbox acknowledgement, the receipt makes it
    // idempotent on reconnect.
    return proof
        .save(player, RECEIPT, batch.token().toString())
        .thenCompose(ignored -> mail.acknowledge(player.getUniqueId(), batch.token()))
        .thenRunAsync(
            () -> {
              if (player.isOnline()
                  && receipt(player).filter(batch.token().toString()::equals).isPresent()) {
                player.sendMessage(Component.text(MailCopy.claimCollected(batch.items().size())));
                player.getPersistentDataContainer().remove(RECEIPT);
              }
            },
            context.scheduler().mainThread());
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(player)) return;
    letters.unread(player);
    if (!busy.add(player.getUniqueId())) {
      return;
    }
    var _ =
        recover(player)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  busy.remove(player.getUniqueId());
                  if (failure != null) {
                    failed(player, failure);
                  }
                },
                context.scheduler().mainThread());
  }

  private CompletableFuture<Void> recover(Player player) {
    var receipt = receipt(player);
    if (receipt.isEmpty()) {
      return CompletableFuture.completedFuture(null);
    }
    return mail.acknowledge(player.getUniqueId(), UUID.fromString(receipt.get()))
        .thenRunAsync(
            () -> player.getPersistentDataContainer().remove(RECEIPT),
            context.scheduler().mainThread());
  }

  private static Optional<String> receipt(Player player) {
    return Optional.ofNullable(
        player.getPersistentDataContainer().get(RECEIPT, PersistentDataType.STRING));
  }

  private static int capacity(Player player) {
    var free = 0;
    for (var slot = 0; slot < 36; slot++) {
      var item = player.getInventory().getItem(slot);
      if (item == null || item.isEmpty()) {
        free++;
      }
    }
    return Math.min(free, 16);
  }

  private void failed(Player player, Throwable failure) {
    context
        .logger()
        .error("Mail delivery for {} needs reconciliation", player.getUniqueId(), failure);
    player.sendMessage(Component.text(MailCopy.errorReconciliation()));
  }
}
