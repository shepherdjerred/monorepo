package com.shepherdjerred.thestorm.sndbots.app.battle;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Bots for a battle over ground, without Search and Destroy's lobby, kits or bombs. The caller owns
 * the rules (who is on which side, who lives, what is equipped and who wins); this moves and fights
 * the bodies. Call on the main thread; futures complete there too.
 */
public interface BattleBots {

  /**
   * The ground to fight on.
   *
   * @param world the world's id
   * @param extent the blocks bots may walk among
   * @param bases where each side starts, by side name
   */
  record Field(UUID world, Extent extent, Map<String, Spot> bases) {

    public Field {
      bases = Map.copyOf(bases);
      if (bases.size() != 2) {
        throw new IllegalArgumentException("a battle has two sides, not " + bases.size());
      }
    }
  }

  /**
   * How far a field reaches.
   *
   * @param min the chunk with the lowest coordinates
   * @param max the chunk with the highest coordinates, inclusive
   * @param minY the lowest block bots may walk over
   * @param maxY the highest block bots may walk through
   */
  record Extent(Cell min, Cell max, int minY, int maxY) {

    public Extent {
      if (max.x() < min.x() || max.z() < min.z() || maxY <= minY) {
        throw new IllegalArgumentException("a field needs its corners in order");
      }
    }
  }

  /** Ground bots can walk, worked out from a field's blocks as they stood. */
  interface Survey {

    Field field();

    /**
     * Places to stand in each chunk, spread out, each reachable from both bases and back. A chunk
     * nobody can walk into is absent.
     */
    Map<Cell, List<Spot>> posts();

    /**
     * How far it is to walk from one chunk of {@link #posts} to another, in blocks; hills, walls
     * and water make it longer than it looks on a map.
     */
    double walk(Cell from, Cell to);

    /** How long working it out took, off the main thread. */
    Duration took();

    /** How many cells a body can stand in. */
    int walkable();
  }

  /**
   * One bot to enlist.
   *
   * @param side its side, one of the field's bases
   * @param archer whether it fights with a bow
   * @param skill how well it fights, 0 to 1
   */
  record Recruit(String side, boolean archer, double skill) {}

  /**
   * Where a bot reaches for its weapons.
   *
   * @param melee the hotbar slot it swings from
   * @param bow the hotbar slot it shoots from, if it is an archer
   */
  record Hands(int melee, Optional<Integer> bow) {}

  /** An enlisted bot; {@code id} is the id of the player entity that embodies it. */
  record Soldier(UUID id, String name, Hands hands) {}

  /**
   * How the bots are doing, for operators.
   *
   * @param frozen how often a bot stood stuck on its way somewhere
   * @param rescued how often a stuck bot had to be moved
   * @param sectionP95Millis how long recent ticks spent on bots, 95th percentile
   * @param governorLevel how far thinking is throttled, 0 for not at all
   */
  record Vitals(int frozen, int rescued, double sectionP95Millis, int governorLevel) {}

  /** What a creature fighting in a battle is. */
  enum Beast {
    GOLEM,
    WOLF
  }

  /**
   * A battle in progress. One whose ground turns into something bots do not know stops where it is:
   * from then on {@link #alive} throws, and all that is left is to {@link #close} it.
   */
  interface Battle {

    /** Makes a body for {@code recruit}; it takes no part until it is {@link #spawn spawned}. */
    Soldier enlist(Recruit recruit);

    /** Starts a life for the bot {@code id} at {@code at}, full of health and empty-handed. */
    void spawn(UUID id, Spot at);

    /** Whether the bot {@code id} has a living body. */
    boolean alive(UUID id);

    /** Adds a human to {@code side}; bots see, fight and support them. */
    void join(UUID human, String side);

    void leave(UUID human);

    /** Has bots treat the creature {@code entity} as one of {@code side}'s, until it is gone. */
    void unleash(UUID entity, Beast beast, String side);

    /** Replaces {@code side}'s orders, most important first. */
    void orders(String side, List<Order> orders);

    /**
     * Replaces what is about to blow up. Until the next call, every bot within reach of one runs
     * clear of it before it does anything else with its feet.
     */
    void avoid(List<Danger> dangers);

    /**
     * Says that the caller has just changed the block at {@code at}, for bots to know of it by the
     * next tick. The server announces what players, blasts and water do, but not what a plugin
     * does.
     */
    void changed(Spot at);

    Vitals vitals();

    /** Ends the battle and removes every bot. */
    void close();
  }

  /** Reads {@code field}'s blocks and works out where bots can go. */
  CompletableFuture<Survey> survey(Field field);

  /** Starts a battle on {@code survey}; only one runs at a time. */
  Battle open(Survey survey);
}
