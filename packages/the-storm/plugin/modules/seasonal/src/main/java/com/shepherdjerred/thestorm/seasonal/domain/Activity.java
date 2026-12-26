package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;

/**
 * One thing to do during an event. Each variant validates its own content; an event checks what
 * spans activities (unique ids, advent doors fitting the window).
 *
 * <p>A variant has a record here, a YAML type in the adapter's mix-in, and a display in the Paper
 * adapter. Content activities are run by their owning modules.
 */
public sealed interface Activity {

  /** Stable id, unique within the event; stored with progress and reward claims. */
  String id();

  /** Player-facing name. */
  String name();

  /** An activity that the calendar lists and another module runs. */
  sealed interface Content extends Activity {}

  record Quests(String id, String name, List<String> quests) implements Content {
    public Quests {
      requireIdentity(id, name);
      quests = List.copyOf(quests);
      if (quests.isEmpty() || new HashSet<>(quests).size() != quests.size()) {
        throw new IllegalArgumentException("a quest activity needs distinct quest ids");
      }
      quests.forEach(Activity::requireContentId);
    }
  }

  record Npc(String id, String name, String npc) implements Content {
    public Npc {
      requireIdentity(id, name);
      requireContentId(npc);
    }
  }

  record Shop(String id, String name, String catalog) implements Content {
    public Shop {
      requireIdentity(id, name);
      requireContentId(catalog);
    }
  }

  /** A skill XP multiplier that can be limited to weekends within the event. */
  record XpBoost(String id, String name, double factor, boolean weekendsOnly) implements Activity {
    public XpBoost {
      requireIdentity(id, name);
      if (!(factor > 1.0 && Double.isFinite(factor))) {
        throw new IllegalArgumentException("a seasonal XP boost factor must be finite and above 1");
      }
    }

    public boolean appliesOn(LocalDate day) {
      return !weekendsOnly
          || day.getDayOfWeek() == DayOfWeek.SATURDAY
          || day.getDayOfWeek() == DayOfWeek.SUNDAY;
    }
  }

  /**
   * Doors near the main world's spawn: daily trick-or-treat visits, or an advent calendar where
   * door {@code i} opens on day {@code i} of the event.
   */
  record Doors(
      String id,
      String name,
      DoorSchedule schedule,
      int spawnRadius,
      List<Door> doors,
      List<Outcome> outcomes)
      implements Activity {
    public Doors {
      requireIdentity(id, name);
      if (spawnRadius < 1 || spawnRadius > 256) {
        throw new IllegalArgumentException("spawnRadius must be 1..256");
      }
      doors = List.copyOf(doors);
      if (doors.isEmpty() || doors.size() > 64) {
        throw new IllegalArgumentException("a doors activity needs 1..64 doors");
      }
      if (schedule instanceof DoorSchedule.Daily(var visits) && visits > doors.size()) {
        throw new IllegalArgumentException("visitsPerDay must not exceed the door count");
      }
      var positions = new HashSet<String>();
      for (var door : doors) {
        if (!positions.add(door.east() + "," + door.up() + "," + door.south())) {
          throw new IllegalArgumentException("seasonal doors must have unique positions");
        }
        long east = door.east();
        long south = door.south();
        if (east * east + south * south > (long) spawnRadius * spawnRadius) {
          throw new IllegalArgumentException("seasonal door is outside its spawn radius");
        }
      }
      outcomes = List.copyOf(outcomes);
      if (outcomes.isEmpty()) {
        throw new IllegalArgumentException("door outcomes must not be empty");
      }
      var weight = 0;
      for (var outcome : outcomes) {
        weight = Math.addExact(weight, outcome.weight());
      }
    }
  }

  /** Collectibles placed in the world; tiers pay out as a player finds more of them. */
  record Hunt(
      String id, String name, HuntDisplay display, List<HuntItem> items, List<HuntTier> tiers)
      implements Activity {
    public Hunt {
      requireIdentity(id, name);
      items = List.copyOf(items);
      if (items.isEmpty() || items.size() > 256) {
        throw new IllegalArgumentException("a hunt needs 1..256 items");
      }
      var ids = new HashSet<String>();
      var positions = new HashSet<String>();
      for (var item : items) {
        if (!ids.add(item.id())) {
          throw new IllegalArgumentException("duplicate hunt item: " + item.id());
        }
        if (!positions.add(item.world() + ":" + item.x() + "," + item.y() + "," + item.z())) {
          throw new IllegalArgumentException("hunt items must have unique positions");
        }
      }
      tiers = List.copyOf(tiers);
      if (tiers.isEmpty()) {
        throw new IllegalArgumentException("a hunt needs at least one reward tier");
      }
      var previous = 0;
      for (var tier : tiers) {
        if (tier.finds() <= previous || tier.finds() > items.size()) {
          throw new IllegalArgumentException(
              "hunt tiers must rise strictly and stay within the item count");
        }
        previous = tier.finds();
      }
    }
  }

  /**
   * A server-wide counter; every contributor above the minimum earns each tier reached. {@code
   * howTo} tells players in one line what counts, because a goal's name rarely does.
   */
  record Goal(
      String id,
      String name,
      String howTo,
      Metric metric,
      long minContribution,
      List<GoalTier> tiers)
      implements Activity {
    public Goal {
      requireIdentity(id, name);
      if (howTo.isBlank()) {
        throw new IllegalArgumentException("a goal must say how to help");
      }
      if (minContribution < 1) {
        throw new IllegalArgumentException("minContribution must be at least 1");
      }
      tiers = List.copyOf(tiers);
      if (tiers.isEmpty()) {
        throw new IllegalArgumentException("a goal needs at least one tier");
      }
      var previous = 0L;
      for (var tier : tiers) {
        if (tier.at() <= previous) {
          throw new IllegalArgumentException("goal tiers must rise strictly");
        }
        previous = tier.at();
      }
    }

    /** The last tier's threshold, which fills the progress bar. */
    public long target() {
      return tiers.getLast().at();
    }
  }

  /** A ranked per-player score; prizes go to the top ranks once the event is over. */
  record Contest(String id, String name, Metric metric, List<Prize> prizes) implements Activity {
    public Contest {
      requireIdentity(id, name);
      prizes = List.copyOf(prizes);
      if (prizes.isEmpty()) {
        throw new IllegalArgumentException("a contest needs at least one prize");
      }
      var next = 1;
      for (var prize : prizes) {
        if (prize.fromRank() != next) {
          throw new IllegalArgumentException("contest prizes must cover ranks from 1 without gaps");
        }
        next = prize.toRank() + 1;
      }
      if (next - 1 > 100) {
        throw new IllegalArgumentException("contest prizes may cover at most 100 ranks");
      }
    }

    /** How many ranks earn a prize. */
    public int prizedRanks() {
      return prizes.getLast().toRank();
    }
  }

  /** Themed items that ordinary mobs drop while the event runs. */
  record Drops(String id, String name, List<Drop> table) implements Activity {
    public Drops {
      requireIdentity(id, name);
      table = List.copyOf(table);
      if (table.isEmpty()) {
        throw new IllegalArgumentException("a drops activity needs at least one drop");
      }
    }
  }

  private static void requireIdentity(String id, String name) {
    if (!id.matches("[a-z][a-z0-9_]{0,31}")) {
      throw new IllegalArgumentException("invalid activity id: " + id);
    }
    if (name.isBlank()) {
      throw new IllegalArgumentException("activity name must not be blank");
    }
  }

  private static void requireContentId(String id) {
    if (!id.matches("[a-z][a-z0-9_-]{0,63}")) {
      throw new IllegalArgumentException("invalid seasonal content reference: " + id);
    }
  }
}
