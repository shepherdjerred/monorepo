package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import java.util.UUID;
import org.bukkit.Server;

/**
 * Chat's ignore lists for other modules: teleport requests and payment notices. A sender holding
 * the staff permission is never blocked, as in chat and private messages. Main thread.
 */
public final class ChatIgnores implements IgnoreLookup {

  private final ChatService service;
  private final Server server;

  public ChatIgnores(ChatService service, Server server) {
    this.service = service;
    this.server = server;
  }

  @Override
  public boolean ignores(UUID recipient, UUID sender) {
    var online = server.getPlayer(sender);
    return service.profile(recipient).blocks(sender, online != null && Speakers.isStaff(online));
  }
}
