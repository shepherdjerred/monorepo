package com.shepherdjerred.thestorm.arena.app;

import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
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

  /** A death the game could not tell the cause of. */
  public static final String UNKNOWN_CAUSE = "unknown";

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
    private final Map<String, Integer> deathCauses = new HashMap<>();
    private final Map<EmeraldUse, ArenaRun.Purchases> purchases = new EnumMap<>(EmeraldUse.class);
    private int talents;
    private boolean dead;
    private @Nullable String downedBy;
    private long crystals;
    private int vaults;
    private int emeralds;
    private long survivalXp;

    Score(Entrant entrant) {
      this.entrant = entrant;
      this.counted = entrant.human();
    }

    ArenaRun.Fighter fighter() {
      var causes = new HashMap<>(deathCauses);
      if (downedBy != null) {
        // Someone still down was not revived before the run, or their part in it, was over.
        causes.merge(downedBy, 1, Integer::sum);
      }
      return new ArenaRun.Fighter(
          entrant.who(),
          new ArenaRun.Combat(reached, kills, causes),
          new ArenaRun.Earned(crystals, vaults, emeralds, survivalXp),
          new ArenaRun.Progress(purchases, talents));
    }
  }

  private final UUID id;
  private final ArenaRun.Arena arena;
  private final Instant startedAt;
  private final List<String> districtsOpened = new ArrayList<>();
  private final Map<UUID, Score> scores = new LinkedHashMap<>();
  private int openPayouts;
  private @Nullable Instant endedAt;
  private ArenaRun.Ending ending = ArenaRun.Ending.FALLEN;

  public RunTally(UUID id, ArenaRun.Arena arena, Instant startedAt, List<Entrant> entrants) {
    this.id = id;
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
    score.dead = false;
  }

  /** The arena credited {@code player} with an enemy. */
  public void killed(UUID player) {
    fighting(player).kills++;
  }

  /** {@code cause} knocked {@code player} down; they can still be revived. */
  public void downed(UUID player, String cause) {
    var score = fighting(player);
    if (score.downedBy != null) {
      throw new IllegalStateException(player + " is already down");
    }
    score.downedBy = cause;
  }

  /** {@code player} was picked up again. */
  public void revived(UUID player) {
    var score = fighting(player);
    if (score.downedBy == null) {
      throw new IllegalStateException(player + " is not down");
    }
    score.downedBy = null;
  }

  /**
   * {@code player} died, or bled out while down. Either way it is one death, by whatever knocked
   * them down.
   */
  public void died(UUID player) {
    var score = fighting(player);
    var cause = score.downedBy == null ? UNKNOWN_CAUSE : score.downedBy;
    score.deathCauses.merge(cause, 1, Integer::sum);
    score.downedBy = null;
    score.dead = true;
  }

  /** Whether {@code player} is dead until the next wave or round. */
  public boolean dead(UUID player) {
    var score = scores.get(player);
    return score != null && score.dead;
  }

  /** {@code player} paid {@code emeralds} for something. */
  public void bought(UUID player, EmeraldUse use, int emeralds) {
    var price = positive(emeralds);
    var purchases = fighting(player).purchases;
    purchases.put(use, purchases.getOrDefault(use, ArenaRun.Purchases.NONE).and(price));
  }

  /** The team opened {@code district}. */
  public void opened(String district) {
    districtsOpened.add(district);
  }

  /** {@code player} made a class choice. */
  public void talent(UUID player) {
    fighting(player).talents++;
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
  public void end(Instant at, ArenaRun.Ending how) {
    if (endedAt != null) {
      throw new IllegalStateException("the run already ended");
    }
    endedAt = at;
    ending = how;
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
        : Optional.of(
            new ArenaRun(
                id,
                arena,
                new ArenaRun.Course(startedAt, ended, ending, districtsOpened),
                fighters));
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
