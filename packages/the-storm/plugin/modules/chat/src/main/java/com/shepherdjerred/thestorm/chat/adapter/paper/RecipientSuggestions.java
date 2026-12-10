package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.mojang.brigadier.suggestion.Suggestion;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;
import org.bukkit.command.CommandSender;

/**
 * The names {@code /msg} completes: the viewer's online friends first, then the other visible
 * online players, then the virtual host while they are on. Brigadier clients may sort what they are
 * sent; the order here is the server's, and the one that is tested.
 */
public final class RecipientSuggestions {
  private final Server server;
  private final HostPresence hosts;
  private final PlayerNameSuggestions names;

  public RecipientSuggestions(Server server, HostPresence hosts, PlayerNameSuggestions names) {
    this.server = server;
    this.hosts = hosts;
    this.names = names;
  }

  HostPresence hosts() {
    return hosts;
  }

  /** The suggestions for the name {@code builder} is completing, in display order. */
  public CompletableFuture<Suggestions> suggest(CommandSender viewer, SuggestionsBuilder builder) {
    var prefix = builder.getRemaining().toLowerCase(Locale.ROOT);
    return names
        .suggest(viewer, builder, PlayerNameSuggestions.Scope.ONLINE)
        .thenApply(online -> {
          var ordered = new ArrayList<>(online.getList());
          hosts
              .active()
              .filter(host -> server.getPlayer(host.uuid()) == null)
              .filter(host -> host.name().toLowerCase(Locale.ROOT).startsWith(prefix))
              .ifPresent(host -> ordered.add(new Suggestion(online.getRange(), host.name())));
          return new Suggestions(online.getRange(), ordered);
        });
  }
}
