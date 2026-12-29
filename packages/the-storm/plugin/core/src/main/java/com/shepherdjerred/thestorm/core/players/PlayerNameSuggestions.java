package com.shepherdjerred.thestorm.core.players;

import com.mojang.brigadier.LiteralMessage;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.context.StringRange;
import com.mojang.brigadier.suggestion.Suggestion;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.domain.CoreCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * Player-name completion that lists the viewer's online friends first, then their offline friends
 * (when the command accepts offline recipients), then everyone else online. Every online player is
 * filtered through {@link PlayerVisibility#visibleTo}, so vanished staff are never suggested to
 * players who cannot see them; a hidden friend is suggested only as an offline friend, exactly as
 * if they had logged out. The viewer is never suggested. Main thread only.
 *
 * <p>Brigadier sorts suggestions alphabetically when a builder builds them; {@link #suggest} sends
 * them in this order instead. Clients may re-sort them.
 */
public final class PlayerNameSuggestions {

  /** Which players a command can name. */
  public enum Scope {
    /** Players who are online and visible to the viewer. */
    ONLINE,
    /** Also include friends who are offline (or hidden) before other online players. */
    ONLINE_AND_OFFLINE_FRIENDS
  }

  private static final LiteralMessage FRIEND = new LiteralMessage(CoreCopy.suggestionsFriend());
  private static final LiteralMessage OFFLINE_FRIEND =
      new LiteralMessage(CoreCopy.suggestionsOfflineFriend());

  private final Server server;
  private final Optional<Friends> friends;
  private final Optional<PlayerDirectory> directory;

  /** For commands that allow targeting yourself and any visible online player. */
  public static CompletableFuture<Suggestions> online(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    PlayerHandles.visibleNames(context.getSource().getSender())
        .filter(name -> startsWith(name, prefix))
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  /**
   * @param friends the friends port, or empty when the friends module is off (completion then lists
   *     visible online players only)
   */
  public PlayerNameSuggestions(Server server, Optional<Friends> friends) {
    this(server, friends, Optional.empty());
  }

  /** Verifies offline friend names against the same directory used to address letters. */
  public PlayerNameSuggestions(
      Server server, Optional<Friends> friends, Optional<PlayerDirectory> directory) {
    this.server = server;
    this.friends = friends;
    this.directory = directory;
  }

  /** The names {@code viewer} may complete, in display order, that start with {@code prefix}. */
  public List<String> names(CommandSender viewer, String prefix, Scope scope) {
    return candidates(viewer, prefix, scope).stream().map(Candidate::name).toList();
  }

  /** The suggestions for the word {@code builder} is completing, in display order. */
  public CompletableFuture<Suggestions> suggest(
      CommandSender viewer, SuggestionsBuilder builder, Scope scope) {
    var range = StringRange.between(builder.getStart(), builder.getInput().length());
    var suggestions = new ArrayList<Suggestion>();
    var candidates = candidates(viewer, builder.getRemaining(), scope);
    var checked = candidates.stream().map(this::resolvesToFriend).toList();
    return CompletableFuture.allOf(checked.toArray(CompletableFuture[]::new))
        .thenApply(ignored -> {
          for (var i = 0; i < candidates.size(); i++) {
            var candidate = candidates.get(i);
            if (!checked.get(i).join()) continue;
            suggestions.add(
                switch (candidate.kind()) {
                  case ONLINE_FRIEND -> new Suggestion(range, candidate.name(), FRIEND);
                  case ONLINE -> new Suggestion(range, candidate.name());
                  case OFFLINE_FRIEND -> new Suggestion(range, candidate.name(), OFFLINE_FRIEND);
                });
          }
          return new Suggestions(range, suggestions);
        });
  }

  private CompletableFuture<Boolean> resolvesToFriend(Candidate candidate) {
    if (candidate.kind() != Kind.OFFLINE_FRIEND || directory.isEmpty())
      return CompletableFuture.completedFuture(true);
    return directory
        .orElseThrow()
        .byName(candidate.name())
        .thenApply(player ->
            player.map(KnownPlayer::uuid).filter(candidate.id().orElseThrow()::equals).isPresent());
  }

  /** A Brigadier provider over {@link #suggest} for the command's sender. */
  public SuggestionProvider<CommandSourceStack> provider(Scope scope) {
    return (context, builder) -> suggest(context.getSource().getSender(), builder, scope);
  }

  private enum Kind {
    ONLINE_FRIEND,
    ONLINE,
    OFFLINE_FRIEND
  }

  private record Candidate(String name, Kind kind, Optional<UUID> id) {}

  private List<Candidate> candidates(CommandSender viewer, String prefix, Scope scope) {
    var typed = prefix.toLowerCase(Locale.ROOT);
    var friendIds = friendIdsOf(viewer);
    var onlineFriends = new ArrayList<String>();
    var others = new ArrayList<String>();
    var shown = new LinkedHashSet<UUID>();
    for (var online : server.getOnlinePlayers()) {
      if (!listed(viewer, online)) {
        continue;
      }
      shown.add(online.getUniqueId());
      var group = friendIds.contains(online.getUniqueId()) ? onlineFriends : others;
      for (var name : PlayerHandles.names(online)) {
        if (startsWith(name, typed)) group.add(name);
      }
    }
    var result = new ArrayList<Candidate>();
    add(result, onlineFriends, Kind.ONLINE_FRIEND);
    if (scope == Scope.ONLINE_AND_OFFLINE_FRIENDS) {
      result.addAll(offlineFriends(friendIds, shown, typed));
    }
    add(result, others, Kind.ONLINE);
    return result;
  }

  private Set<UUID> friendIdsOf(CommandSender viewer) {
    if (viewer instanceof Player player) {
      return friends.map(port -> port.friendsOf(player.getUniqueId())).orElseGet(Set::of);
    }
    return Set.of();
  }

  private static boolean listed(CommandSender viewer, Player online) {
    return !viewer.equals(online)
        && Humans.isHuman(online)
        && PlayerVisibility.visibleTo(viewer, online);
  }

  private static boolean startsWith(String name, String typedLowerCase) {
    return name.toLowerCase(Locale.ROOT).startsWith(typedLowerCase);
  }

  private List<Candidate> offlineFriends(Set<UUID> friendIds, Set<UUID> shown, String typed) {
    var names = new ArrayList<Candidate>();
    for (var friend : friendIds) {
      if (!shown.contains(friend)) {
        friends
            .flatMap(port -> port.knownName(friend))
            .filter(name -> startsWith(name, typed))
            .ifPresent(
                name -> names.add(new Candidate(name, Kind.OFFLINE_FRIEND, Optional.of(friend))));
      }
    }
    return names.stream()
        .sorted(Comparator.comparing(candidate -> candidate.name().toLowerCase(Locale.ROOT)))
        .toList();
  }

  private static void add(List<Candidate> into, List<String> names, Kind kind) {
    names.stream()
        .sorted(Comparator.comparing((String name) -> name.toLowerCase(Locale.ROOT)))
        .forEach(name -> into.add(new Candidate(name, kind, Optional.empty())));
  }
}
