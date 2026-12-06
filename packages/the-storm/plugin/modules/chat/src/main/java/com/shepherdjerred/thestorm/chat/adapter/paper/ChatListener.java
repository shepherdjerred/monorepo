package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.GlobalChatHub;
import com.shepherdjerred.thestorm.chat.app.OutgoingLine;
import com.shepherdjerred.thestorm.chat.domain.ChatCopy;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.safety.ContentPublication;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

/**
 * Routes plain chat to the player's focused channel, or wherever a registered router redirects it
 * (a match team, the dead). Runs on Paper's async chat thread: it only reads chat's in-memory state
 * and permissions.
 */
public final class ChatListener implements Listener {

  private final ChatService service;
  private final GlobalChatHub hub;

  public ChatListener(ChatService service, GlobalChatHub hub) {
    this.service = service;
    this.hub = hub;
  }

  /** Checks the message, narrows the viewers to the channel and installs its renderer. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onChat(AsyncChatEvent event) {
    var player = event.getPlayer();
    if (!service.ready()) {
      event.setCancelled(true);
      player.sendMessage(Feedback.error(ChatCopy.errorLoading()));
      return;
    }
    var raw = PlainTextComponentSerializer.plainText().serialize(event.message());
    var focus = service.profile(player.getUniqueId()).focus();
    var routed = service.route(player.getUniqueId(), focus, raw, false);
    switch (service.prepare(Speakers.of(player), routed.channel().key(), routed.text())) {
      case Result.Ok<OutgoingLine, List<ChatDenial>>(var prepared) -> {
        var line =
            ContentPublication.eventContext(event).map(prepared::withPublication).orElse(prepared);
        event
            .viewers()
            .removeIf(viewer ->
                viewer instanceof Player other
                    && !service.receives(line, other.getUniqueId(), Speakers.isStaff(other)));
        var plain = MiniMessage.miniMessage().deserialize(service.render(line));
        event.renderer(
            new ChannelRenderer(
                line,
                viewer ->
                    viewer instanceof Player other
                        ? service
                            .nameColor(line, other.getUniqueId())
                            .map(color ->
                                MiniMessage.miniMessage()
                                    .deserialize(service.render(line, Optional.of(color))))
                            .orElse(plain)
                        : plain));
        Feedback.noticeCalmed(player, line.message(), service.capsNotice());
      }
      case Result.Err<OutgoingLine, List<ChatDenial>>(var denials) -> {
        event.setCancelled(true);
        player.sendMessage(Feedback.denials(denials));
      }
    }
  }

  /**
   * Publishes the line to Global listeners (Discord) and tells chat's taps once no one has
   * cancelled it.
   */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onDelivered(AsyncChatEvent event) {
    if (event.renderer() instanceof ChannelRenderer renderer) {
      hub.published(renderer.line());
      service.delivered(renderer.line());
    }
  }
}
