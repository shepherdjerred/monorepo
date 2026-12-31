package com.shepherdjerred.thestorm.arena.app;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * What each fighter has done in one run so far. The arenas report what happens; this only adds it
 * up. Anything that cannot happen, such as a kill by someone who never entered, throws. In memory
 * and main thread only.
 */
public final class RunTally {

  /**
   * Someone going into the run.
   *
   * @param who the player and their class
   * @param human whether this is a real player; NPCs and bots are never in the finished run
   */
  public record Entrant(ArenaRun.Who who, boolean human) {}

  private static final class Score {
    private final Entrant entrant;
    private boolean counted;
    private int reached;
    private int kills;
    private int deaths;
    private boolean down;
    private long crystals;
    private int vaults;
    private int emeralds;
    private long survivalXp;

    Score(Entrant entrant) {
      this.entrant = entrant;
      this.counted = entrant.human();
    }

    ArenaRun.Fighter fighter() {
      // Someone still down was not revived before the run, or their part in it, was over.
      var allDeaths = down ? deaths + 1 : deaths;
      return new ArenaRun.Fighter(
          entrant.who(),
          reached,
          new ArenaRun.Combat(kills, allDeaths),
          new ArenaRun.Earned(crystals, vaults, emeralds, survivalXp));
    }
  }

  private final ArenaRun.Arena arena;
  private final Instant startedAt;
  private final Map<UUID, Score> scores = new LinkedHashMap<>();
  private int openPayouts;
  private @Nullable Instant endedAt;
  private boolean victory;

  public RunTally(ArenaRun.Arena arena, Instant startedAt, List<Entrant> entrants) {
    this.arena = arena;
    this.startedAt = startedAt;
    for (var entrant : entrants) {
      if (scores.putIfAbsent(entrant.who().id(), new Score(entrant)) != null) {
        throw new IllegalArgumentException(entrant.who().id() + " entered the run twice");
      }
    }
  }

  /** {@code player} was in for {@code wave}, which is a round in survival. */
  public void reached(UUID player, int wave) {
    var score = fighting(player);
    score.reached = Math.max(score.reached, positive(wave));
  }

  /** The arena credited {@code player} with an enemy. */
  public void killed(UUID player) {
    fighting(player).kills++;
  }

  /** {@code player} was knocked down and can still be revived. */
  public void downed(UUID player) {
    var score = fighting(player);
    if (score.down) {
      throw new IllegalStateException(player + " is already down");
    }
    score.down = true;
  }

  /** {@code player} was picked up again. */
  public void revived(UUID player) {
    var score = fighting(player);
    if (!score.down) {
      throw new IllegalStateException(player + " is not down");
    }
    score.down = false;
  }

  /** {@code player} died, or bled out while down. Either way it is one death. */
  public void died(UUID player) {
    var score = fighting(player);
    score.down = false;
    score.deaths++;
  }

  /** {@code player} earned {@code amount} of the run's own emeralds. */
  public void emeralds(UUID player, int amount) {
    fighting(player).emeralds += positive(amount);
  }

  /** {@code player} earned {@code xp} permanent survival XP. */
  public void survivalXp(UUID player, long xp) {
    fighting(player).survivalXp += positive(xp);
  }

  /** A crystal payout is on its way; the run is not {@link #settled} until it is known. */
  public void payoutStarted() {
    openPayouts++;
  }

  /**
   * A payout is known.
   *
   * @param player who it was for
   * @param crystals what was paid, or 0 if nothing was
   * @param daily whether it was a daily milestone bonus
   */
  public void payoutSettled(UUID player, long crystals, boolean daily) {
    if (openPayouts == 0) {
      throw new IllegalStateException("no payout is open");
    }
    openPayouts--;
    if (crystals == 0) {
      return;
    }
    var score = score(player);
    score.crystals += positive(crystals);
    if (daily) {
      score.vaults++;
    }
  }

  /** The run finished. Only payouts already on their way can still be added. */
  public void end(Instant at, boolean won) {
    if (endedAt != null) {
      throw new IllegalStateException("the run already ended");
    }
    endedAt = at;
    victory = won;
  }

  /** Leaves {@code player} out of the finished run: their account was reset. */
  public void forget(UUID player) {
    var score = scores.get(player);
    if (score != null) {
      score.counted = false;
    }
  }

  /** Whether the run ended and every payout is known. */
  public boolean settled() {
    return endedAt != null && openPayouts == 0;
  }

  /** The finished run, or empty if no human reached its first wave. */
  public Optional<ArenaRun> run() {
    var ended = endedAt;
    if (ended == null || openPayouts > 0) {
      throw new IllegalStateException("the run has not settled");
    }
    var fighters =
        scores.values().stream()
            .filter(score -> score.counted && score.reached > 0)
            .map(Score::fighter)
            .toList();
    return fighters.isEmpty()
        ? Optional.empty()
        : Optional.of(new ArenaRun(arena, new ArenaRun.Time(startedAt, ended), victory, fighters));
  }

  private Score fighting(UUID player) {
    if (endedAt != null) {
      throw new IllegalStateException("the run already ended");
    }
    return score(player);
  }

  private Score score(UUID player) {
    var score = scores.get(player);
    if (score == null) {
      throw new IllegalArgumentException(player + " is not in this run");
    }
    return score;
  }

  private static int positive(int amount) {
    return Math.toIntExact(positive((long) amount));
  }

  private static long positive(long amount) {
    if (amount < 1) {
      throw new IllegalArgumentException("must be at least 1: " + amount);
    }
    return amount;
  }
}
