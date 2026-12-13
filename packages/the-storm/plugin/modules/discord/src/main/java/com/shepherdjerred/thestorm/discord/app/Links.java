package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.discord.domain.PendingLinks;
import java.time.InstantSource;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.random.RandomGenerator;

/**
 * Discord accounts linked to players. A Discord user asks for a code with {@code /link} and types
 * it in game; the link is saved, then kept in memory so posts never wait on the database.
 * Thread-safe.
 */
public final class Links implements LinkedAccounts {

  /**
   * One link.
   *
   * @param player the Minecraft player
   * @param discordUser their Discord user id
   * @param dms whether they want their own results by direct message
   * @param dmMail whether they want mail notices by direct message
   * @param dmTicketReplies whether they want ticket replies by direct message
   * @param dmTownInvites whether they want town invitations by direct message
   */
  public record Link(
      UUID player,
      long discordUser,
      boolean dms,
      boolean dmMail,
      boolean dmTicketReplies,
      boolean dmTownInvites) {
    public Link(UUID player, long discordUser, boolean dms) {
      this(player, discordUser, dms, false, false, false);
    }

    public boolean receives(DmCategory category) {
      return switch (category) {
        case MATCH_RESULTS -> dms;
        case MAIL -> dmMail;
        case TICKET_REPLIES -> dmTicketReplies;
        case TOWN_INVITES -> dmTownInvites;
      };
    }

    Link withDms(DmCategory category, boolean on) {
      return new Link(
          player,
          discordUser,
          category == DmCategory.MATCH_RESULTS ? on : dms,
          category == DmCategory.MAIL ? on : dmMail,
          category == DmCategory.TICKET_REPLIES ? on : dmTicketReplies,
          category == DmCategory.TOWN_INVITES ? on : dmTownInvites);
    }
  }

  private final LinkStore store;
  private final PendingLinks pending;
  private final InstantSource time;
  private final RandomGenerator random;
  private final Map<UUID, Link> byPlayer = new ConcurrentHashMap<>();
  private final CopyOnWriteArrayList<Runnable> listeners = new CopyOnWriteArrayList<>();

  public Links(LinkStore store, PendingLinks pending, InstantSource time, RandomGenerator random) {
    this.store = store;
    this.pending = pending;
    this.time = time;
    this.random = random;
  }

  /** Loads every saved link. */
  public CompletableFuture<Void> load() {
    return store
        .all()
        .thenAccept(all -> {
          all.forEach(link -> byPlayer.put(link.player(), link));
          changed();
        });
  }

  public Cancellable onLinkChange(Runnable listener) {
    listeners.add(listener);
    return () -> listeners.remove(listener);
  }

  private void changed() {
    listeners.forEach(Runnable::run);
  }

  /** A code for {@code discordUser} to type in game with {@code /discord link}. */
  public String start(long discordUser) {
    synchronized (random) {
      return pending.start(discordUser, time.instant(), random);
    }
  }

  /** How long a code lasts, in whole minutes. */
  public long codeMinutes() {
    return pending.ttl().toMinutes();
  }

  /** Links {@code player} to whoever was issued {@code code}; empty for an unknown or old code. */
  public CompletableFuture<Optional<Link>> confirm(UUID player, String code) {
    var discordUser = pending.redeem(code, time.instant());
    if (discordUser.isEmpty()) {
      return CompletableFuture.completedFuture(Optional.empty());
    }
    var link = new Link(player, discordUser.orElseThrow(), false);
    return store
        .link(link, time.instant())
        .thenApply(saved -> {
          byPlayer.values().removeIf(old -> old.discordUser() == link.discordUser());
          byPlayer.put(player, link);
          changed();
          return Optional.of(link);
        });
  }

  /** Unlinks {@code player}; true if they were linked. */
  public CompletableFuture<Boolean> unlink(UUID player) {
    return store
        .unlinkPlayer(player)
        .thenApply(removed -> {
          byPlayer.remove(player);
          if (removed) changed();
          return removed;
        });
  }

  /** Unlinks {@code discordUser}; true if they were linked. */
  public CompletableFuture<Boolean> unlinkDiscord(long discordUser) {
    return store
        .unlinkDiscord(discordUser)
        .thenApply(removed -> {
          byPlayer.values().removeIf(link -> link.discordUser() == discordUser);
          if (removed) changed();
          return removed;
        });
  }

  /** Turns one kind of DM on or off; false if {@code player} is not linked. */
  public CompletableFuture<Boolean> setDms(UUID player, DmCategory category, boolean on) {
    return store
        .setDms(player, category, on)
        .thenApply(linked -> {
          if (linked) {
            byPlayer.computeIfPresent(player, (id, link) -> link.withDms(category, on));
          }
          return linked;
        });
  }

  /** {@code player}'s link, if any. */
  public Optional<Link> of(UUID player) {
    return Optional.ofNullable(byPlayer.get(player));
  }

  /** Immutable copy for a reconciliation pass. */
  public Map<UUID, Link> snapshot() {
    return Map.copyOf(byPlayer);
  }

  @Override
  public Optional<UUID> playerOf(long discordUser) {
    return byPlayer.values().stream()
        .filter(link -> link.discordUser() == discordUser)
        .map(Link::player)
        .findFirst();
  }

  /** Where to DM {@code player} if linked with the chosen category enabled. */
  @Override
  public Optional<Long> dmTarget(UUID player, DmCategory category) {
    return of(player).filter(link -> link.receives(category)).map(Link::discordUser);
  }
}
