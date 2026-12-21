package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.CommandBlocklist;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerCommandSendEvent;

/**
 * Stops players without the bypass permission from reaching Paper/Bukkit internals: namespaced
 * forms of The Storm's own commands (such as {@code /bukkit:pl}) run The Storm's command, blocked
 * commands are denied, and every namespaced command (such as {@code worldedit:wand}) is hidden from
 * their command list. Staff with the bypass permission run the real underlying commands.
 */
public final class CommandBlocklistListener implements Listener {

  private final CommandBlocklist blocklist;
  private final String bypassPermission;
  private final Component blockedMessage;

  public CommandBlocklistListener(
      CommandBlocklist blocklist, String bypassPermission, Component blockedMessage) {
    this.blocklist = blocklist;
    this.bypassPermission = bypassPermission;
    this.blockedMessage = blockedMessage;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onCommand(PlayerCommandPreprocessEvent event) {
    if (!restricted(event.getPlayer())) {
      return;
    }
    var redirect = blocklist.redirectMessage(event.getMessage());
    if (redirect.isPresent()) {
      event.setMessage(redirect.orElseThrow());
      return;
    }
    if (blocklist.blocksMessage(event.getMessage())) {
      event.setCancelled(true);
      event.getPlayer().sendMessage(HouseStyle.error(MessagesCopy.labelServer(), blockedMessage));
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
