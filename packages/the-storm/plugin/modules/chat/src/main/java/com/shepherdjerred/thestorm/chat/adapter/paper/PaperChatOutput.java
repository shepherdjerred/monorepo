package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.ChatOutput;
import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.OutgoingLine;
import com.shepherdjerred.thestorm.chat.app.PrivateLine;
import com.shepherdjerred.thestorm.chat.domain.ChatCopy;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import java.util.UUID;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** Sends lines that do not come from a chat event: command one-shots and relayed messages. */
public final class PaperChatOutput implements ChatOutput {

  private final Server server;
  private final ChatService service;
  private final com.shepherdjerred.thestorm.core.module.@org.jspecify.annotations.Nullable ModuleContext
      context;

  public PaperChatOutput(Server server, ChatService service) {
    this.server = server;
    this.service = service;
    this.context = null;
  }

  public PaperChatOutput(
      com.shepherdjerred.thestorm.core.module.ModuleContext context, ChatService service) {
    this.server = context.plugin().getServer();
    this.service = service;
    this.context = context;
  }

  @Override
  public void deliverExternal(String miniMessage) {
    requireMainThread();
    var component = MiniMessage.miniMessage().deserialize(miniMessage);
    for (var player : server.getOnlinePlayers()) {
      if (service.receivesExternal(player.getUniqueId(), Speakers.isStaff(player))) {
        player.sendMessage(HouseStyle.channel(component));
      }
    }
    server.getConsoleSender().sendMessage(component);
  }

  @Override
  public void deliverPlayerLine(OutgoingLine line) {
    deliver(line);
  }

  /** Sends a player's line to everyone who receives it, and to the console. */
  void deliver(OutgoingLine line) {
    deliver(line, player -> true);
  }

  /**
   * Sends a line to everyone in {@code audience} who receives it, and to the console. An NPC's line
   * is narrowed to its audience on top of the channel's reach.
   */
  void deliver(OutgoingLine line, Predicate<UUID> audience) {
    requireMainThread();
    Component component = MiniMessage.miniMessage().deserialize(service.render(line));
    for (var player : server.getOnlinePlayers()) {
      if (audience.test(player.getUniqueId())
          && service.receives(line, player.getUniqueId(), Speakers.isStaff(player))) {
        var rendered =
            MiniMessage.miniMessage()
                .deserialize(service.render(line, service.nameColor(line, player.getUniqueId())));
        player.sendMessage(HouseStyle.channel(rendered));
      }
    }
    server.getConsoleSender().sendMessage(component);
  }

  /** Shows a private message to its sender and recipient only. */
  void deliverPrivate(PrivateLine line, Player sender, Player recipient) {
    requireMainThread();
    var component = MiniMessage.miniMessage().deserialize(service.renderPrivate(line));
    var channel = HouseStyle.channel(component);
    sender.sendMessage(channel);
    recipient.sendMessage(channel);
    deliverSocialSpy(component, sender, recipient);
  }

  /**
   * Shows a private message addressed to the virtually present host to the sender and SocialSpy.
   */
  void deliverPrivateToVirtualHost(PrivateLine line, Player sender) {
    requireMainThread();
    var component = MiniMessage.miniMessage().deserialize(service.renderPrivate(line));
    sender.sendMessage(HouseStyle.channel(component));
    deliverSocialSpy(component, sender, null);
  }

  private void deliverSocialSpy(
      Component component, Player sender, @org.jspecify.annotations.Nullable Player recipient) {
    var runtime = context;
    if (runtime == null) return;
    for (var viewer : server.getOnlinePlayers()) {
      if (viewer.equals(sender)
          || viewer.equals(recipient)
          || !viewer.hasPermission("thestorm.essentials.socialspy")
          || !service.socialSpy(viewer.getUniqueId())) continue;
      var _ =
          runtime
              .services()
              .require(com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.class)
              .enabled(
                  com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.STAFF,
                  viewer.getUniqueId())
              .whenCompleteAsync(
                  (enabled, failure) -> {
                    if (failure != null) {
                      runtime.logger().error("SocialSpy rollout evaluation failed", failure);
                      return;
                    }
                    if (Boolean.TRUE.equals(enabled)
                        && viewer.isOnline()
                        && viewer.hasPermission("thestorm.essentials.socialspy")
                        && service.socialSpy(viewer.getUniqueId()))
                      viewer.sendMessage(
                          HouseStyle.info(ChatCopy.adminSocialspyLabel(), component));
                  },
                  runtime.scheduler().mainThread());
    }
  }

  private void requireMainThread() {
    if (!server.isPrimaryThread()) {
      throw new IllegalStateException("chat lines must be delivered on the main thread");
    }
  }
}
