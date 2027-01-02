package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import com.shepherdjerred.thestorm.skyplay.domain.race.Flight;
import java.time.Instant;
import org.bukkit.World;
import org.bukkit.entity.Player;

/** A player in a race, from the moment their belongings are taken until they have them back. */
final class Racer {

  enum Stage {
    /** Their belongings are being stored. */
    SAVING,
    /** They wait on the deck. */
    COUNTDOWN,
    FLYING
  }

  private final Player player;
  private final World world;
  private final Course course;
  private final Flight flight;
  private final Hoops hoops;
  private Stage stage = Stage.SAVING;
  private Instant since;
  private Instant moved;
  private boolean carried;
  private int still;
  private long left;

  Racer(Player player, Course course, Flight flight, Hoops hoops) {
    this.player = player;
    this.world = player.getWorld();
    this.course = course;
    this.flight = flight;
    this.hoops = hoops;
    this.since = Instant.EPOCH;
    this.moved = since;
  }

  Player player() {
    return player;
  }

  /** The world the race is in. */
  World world() {
    return world;
  }

  Course course() {
    return course;
  }

  Flight flight() {
    return flight;
  }

  Hoops hoops() {
    return hoops;
  }

  Stage stage() {
    return stage;
  }

  /** When this stage began. */
  Instant since() {
    return since;
  }

  void enter(Stage next, Instant now) {
    stage = next;
    since = now;
    moved = now;
  }

  /** When the racer last moved before {@code now}, which becomes their last movement. */
  Instant moved(Instant now) {
    var before = moved;
    moved = now;
    return before;
  }

  /** Runs {@code move}, a teleport or a change of game mode that the race itself makes. */
  void carry(Runnable move) {
    carried = true;
    try {
      move.run();
    } finally {
      carried = false;
    }
  }

  /** Whether the race itself is moving the racer right now. */
  boolean carried() {
    return carried;
  }

  /** Whether {@code seconds} left of the countdown is news. */
  boolean countTo(long seconds) {
    var news = seconds != left;
    left = seconds;
    return news;
  }

  /** Counts a tick; returns how many in a row the racer has not been gliding. */
  int still(boolean gliding) {
    still = gliding ? 0 : still + 1;
    return still;
  }
}
