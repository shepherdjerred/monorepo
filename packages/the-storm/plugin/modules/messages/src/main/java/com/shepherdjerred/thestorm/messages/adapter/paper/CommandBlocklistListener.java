package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.CommandBlocklist;
import java.util.List;
import java.util.Map;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerCommandSendEvent;

/**
 * Stops players without the bypass permission from seeing Paper/Bukkit plugin and version
 * internals: either replies with a branded custom message (such as {@code /pl} or {@code /about})
 * or denies blocked commands, and hides every namespaced command (such as {@code worldedit:wand})
 * from their command list. Staff with the bypass permission run the real underlying commands.
 */
public final class CommandBlocklistListener implements Listener {

  private final CommandBlocklist blocklist;
  private final String bypassPermission;
  private final Component blockedMessage;
  private final Map<String, List<Component>> customReplies;

  public CommandBlocklistListener(
      CommandBlocklist blocklist, String bypassPermission, Component blockedMessage) {
    this(blocklist, bypassPermission, blockedMessage, Map.of());
  }

  public CommandBlocklistListener(
      CommandBlocklist blocklist,
      String bypassPermission,
      Component blockedMessage,
      Map<String, List<Component>> customReplies) {
    this.blocklist = blocklist;
    this.bypassPermission = bypassPermission;
    this.blockedMessage = blockedMessage;
    this.customReplies = Map.copyOf(customReplies);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onCommand(PlayerCommandPreprocessEvent event) {
    if (!restricted(event.getPlayer())) {
      return;
    }
    var customKey = blocklist.customReplyForMessage(event.getMessage());
    if (customKey.isPresent()) {
      var lines = customReplies.get(customKey.orElseThrow());
      if (lines != null && !lines.isEmpty()) {
        event.setCancelled(true);
        lines.forEach(event.getPlayer()::sendMessage);
        return;
      }
    }
    if (blocklist.blocksMessage(event.getMessage())) {
      event.setCancelled(true);
      event.getPlayer().sendMessage(HouseStyle.error("Server", blockedMessage));
    }
  }

  @EventHandler
  public void onCommandList(PlayerCommandSendEvent event) {
    if (restricted(event.getPlayer())) {
      event.getCommands().removeIf(blocklist::hidesFromClient);
    }
  }

  private boolean restricted(Player player) {
    return !player.hasPermission(bypassPermission);
  }
}
