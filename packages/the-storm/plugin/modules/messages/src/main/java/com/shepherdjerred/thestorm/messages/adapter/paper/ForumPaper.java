package com.shepherdjerred.thestorm.messages.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.adapter.http.ForumClient;
import com.shepherdjerred.thestorm.messages.adapter.http.ForumClient.Announcement;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Optional;
import java.util.function.BooleanSupplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/** Links the invoking player's identity and shows recent public forum news at join. */
public final class ForumPaper implements Listener, AutoCloseable {
  private final ModuleContext context;
  private final ForumClient forum;
  private final BooleanSupplier suppressJoinHeadline;
  private volatile Optional<Announcement> announcement = Optional.empty();
  private boolean closed;

  private ForumPaper(
      ModuleContext context, ForumClient forum, BooleanSupplier suppressJoinHeadline) {
    this.context = context;
    this.forum = forum;
    this.suppressJoinHeadline = suppressJoinHeadline;
  }

  public static Optional<ForumPaper> install(ModuleContext context) {
    return install(context, () -> false);
  }

  public static Optional<ForumPaper> install(
      ModuleContext context, BooleanSupplier suppressJoinHeadline) {
    var origin = System.getenv("STORM_FORUM_INTERNAL_ORIGIN");
    var token = System.getenv("STORM_FORUM_MINECRAFT_LINK_TOKEN");
    if (origin == null && token == null) return Optional.empty();
    if (origin == null || token == null) {
      throw new IllegalStateException(
          "Storm Forum requires both its internal origin and link credential");
    }
    var installed = new ForumPaper(context, new ForumClient(origin, token), suppressJoinHeadline);
    context.plugin().getServer().getPluginManager().registerEvents(installed, context.plugin());
    return Optional.of(installed);
  }

  public void register(CommandRegistrar commands) {
    var node =
        Commands.literal("forum")
            .then(
                Commands.literal("link")
                    .then(
                        Commands.argument("code", word())
                            .executes(call -> {
                              if (call.getSource().getSender() instanceof Player player) {
                                link(player, getString(call, "code"));
                              } else {
                                call.getSource()
                                    .getSender()
                                    .sendMessage(MessagesCopy.forumPlayerCommand());
                              }
                              return Command.SINGLE_SUCCESS;
                            })))
            .build();
    commands.register(node);
  }

  private void link(Player player, String code) {
    if (!code.matches("(?i)[a-f0-9]{32}")) {
      player.sendMessage(
          HouseStyle.error(
              MessagesCopy.labelForum(), Component.text(MessagesCopy.forumCodePrompt())));
      return;
    }
    var _ =
        forum
            .link(player.getUniqueId(), player.getName(), code)
            .whenCompleteAsync(
                (result, failure) -> {
                  if (closed || !player.isOnline()) return;
                  if (failure != null) {
                    player.sendMessage(
                        HouseStyle.error(
                            MessagesCopy.labelForum(),
                            Component.text(MessagesCopy.forumUnavailable())));
                  } else {
                    player.sendMessage(
                        switch (result) {
                          case LINKED ->
                              HouseStyle.success(
                                  MessagesCopy.labelForum(),
                                  Component.text(MessagesCopy.forumLinked()));
                          case CODE_UNAVAILABLE ->
                              HouseStyle.error(
                                  MessagesCopy.labelForum(),
                                  Component.text(MessagesCopy.forumCodeUnavailable()));
                          case FAILED ->
                              HouseStyle.error(
                                  MessagesCopy.labelForum(),
                                  Component.text(MessagesCopy.forumUnavailable()));
                        });
                  }
                },
                context.scheduler().mainThread());
  }

  public Optional<Announcement> announcement() {
    return announcement;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void joined(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    // A first join already has a full chat; the news waits for the next visit.
    var returning = player.hasPlayedBefore();
    var _ =
        forum
            .latest()
            .thenAcceptAsync(
                latest -> {
                  if (closed) return;
                  announcement = latest;
                  if (returning && player.isOnline() && !suppressJoinHeadline.getAsBoolean()) {
                    latest.ifPresent(item ->
                        player.sendMessage(
                            HouseStyle.info(
                                MessagesCopy.labelForum(),
                                Component.text(item.title())
                                    .clickEvent(ClickEvent.openUrl(item.url())))));
                  }
                },
                context.scheduler().mainThread());
  }

  @Override
  public void close() {
    closed = true;
    HandlerList.unregisterAll(this);
    forum.close();
  }
}
