package com.shepherdjerred.thestorm.discord.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.discord.app.DmCategory;
import com.shepherdjerred.thestorm.discord.app.Links;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;
import org.slf4j.Logger;

/**
 * {@code /discord}, {@code /discord link <code>}, {@code /discord unlink} and {@code /discord dms
 * <on|off>}. Saves run off the main thread; answers come back on it.
 */
public final class LinkCommands {

  private static final String CODE = "code";

  private final Links links;
  private final String inviteUrl;
  private final Executor mainThread;
  private final Logger logger;

  public LinkCommands(Links links, String inviteUrl, Executor mainThread, Logger logger) {
    this.links = links;
    this.inviteUrl = inviteUrl;
    this.mainThread = mainThread;
    this.logger = logger;
  }

  /** Registers {@code /discord}. */
  public void register(CommandRegistrar commands) {
    commands.register(discord());
  }

  private LiteralCommandNode<CommandSourceStack> discord() {
    return Commands.literal("discord")
        .executes(this::usage)
        .then(
            Commands.literal("link")
                .executes(this::usage)
                .then(
                    Commands.argument(CODE, StringArgumentType.word())
                        .executes(context ->
                            asPlayer(
                                context,
                                player ->
                                    links
                                        .confirm(
                                            player, StringArgumentType.getString(context, CODE))
                                        .thenApply(linked ->
                                            linked.isPresent()
                                                ? ok(
                                                    "Linked to Discord. Use /discord dms"
                                                        + " on to get your minigame results"
                                                        + " there.")
                                                : error(
                                                    "That code is wrong or expired. Use"
                                                        + " /link in Discord for a new"
                                                        + " one."))))))
        .then(
            Commands.literal("unlink")
                .executes(context ->
                    asPlayer(
                        context,
                        player ->
                            links
                                .unlink(player)
                                .thenApply(removed ->
                                    removed
                                        ? ok("Unlinked from Discord.")
                                        : error("You are not linked to Discord.")))))
        .then(
            Commands.literal("dms")
                .then(Commands.literal("on").executes(context -> dms(context, true)))
                .then(Commands.literal("off").executes(context -> dms(context, false))))
        .build();
  }

  private int dms(CommandContext<CommandSourceStack> context, boolean on) {
    return asPlayer(
        context,
        player ->
            links
                .setDms(player, DmCategory.MATCH_RESULTS, on)
                .thenApply(linked ->
                    !linked
                        ? linkFirstMessage(inviteUrl)
                        : ok(
                            on
                                ? "Your minigame results will be sent to you on Discord."
                                : "Your minigame results will no longer be sent to you.")));
  }

  private int usage(CommandContext<CommandSourceStack> context) {
    context.getSource().getSender().sendMessage(usageMessage(inviteUrl));
    return Command.SINGLE_SUCCESS;
  }

  static Component usageMessage(String inviteUrl) {
    return Component.text("Join The Storm on Discord: ", NamedTextColor.GRAY)
        .append(clickableInvite(inviteUrl))
        .append(Component.newline())
        .append(
            Component.text(
                "Use /link in Discord, then /discord link <code> here."
                    + " /discord unlink and /discord dms <on|off> manage it.",
                NamedTextColor.GRAY));
  }

  static Component linkFirstMessage(String inviteUrl) {
    return error("Link to Discord first: join ")
        .append(clickableInvite(inviteUrl))
        .append(error(" and run /link there."));
  }

  private static Component clickableInvite(String inviteUrl) {
    return Component.text(inviteUrl, NamedTextColor.AQUA, TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.openUrl(inviteUrl))
        .hoverEvent(HoverEvent.showText(Component.text("Click to open The Storm's Discord")));
  }

  private int asPlayer(
      CommandContext<CommandSourceStack> context,
      Function<UUID, CompletableFuture<Component>> work) {
    if (!(context.getSource().getSender() instanceof Player player)) {
      context
          .getSource()
          .getSender()
          .sendMessage(error("Only players can link a Discord account."));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        work.apply(player.getUniqueId())
            .whenCompleteAsync(
                (reply, failure) -> {
                  if (failure != null) {
                    logger.error("A Discord link command failed", failure);
                    player.sendMessage(error("That did not work; try again in a moment."));
                  } else if (player.isOnline()) {
                    player.sendMessage(reply);
                  }
                },
                mainThread);
    return Command.SINGLE_SUCCESS;
  }

  private static Component ok(String text) {
    return Component.text(text, NamedTextColor.GREEN);
  }

  private static Component error(String text) {
    return Component.text(text, NamedTextColor.RED);
  }
}
