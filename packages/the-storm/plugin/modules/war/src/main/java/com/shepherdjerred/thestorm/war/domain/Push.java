package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Those of a squad who went in together to take its chunk, and how they are doing. */
final class Push {

  /** So many who missed it go after it together. */
  private static final int SECOND_WAVE = 2;

  /** How long it may go on without anybody in its chunk, or halted for want of bots. */
  private static final double STALLED_SECONDS = 20;

  /** How long it may fight over its chunk without taking it. */
  private static final double PATIENCE_SECONDS = 60;

  private final Aim order;
  private final Optional<Tile> aside;
  private final WarConfig.Squads rules;
  private final Set<UUID> party = new LinkedHashSet<>();
  private int sent;
  private boolean halted;
  private double lasted;
  private double stalled;

  /**
   * @param order what the squad was told
   * @param aside another chunk for half of them to take, if there is one
   * @param bots who goes
   */
  Push(Aim order, Optional<Tile> aside, Collection<UUID> bots, WarConfig.Squads rules) {
    this.order = order;
    this.aside = aside;
    this.rules = rules;
    party.addAll(bots);
    sent = party.size();
  }

  boolean has(UUID bot) {
    return party.contains(bot);
  }

  /** Goes on without {@code bots}, who are missed no more than if they had never gone. */
  void dismiss(Collection<UUID> bots) {
    var before = party.size();
    party.removeAll(bots);
    sent -= before - party.size();
  }

  /**
   * Goes on for {@code seconds}.
   *
   * @param here those of the squad who are where it gathered
   */
  void advance(Scene scene, List<UUID> here, double seconds) {
    lasted += seconds;
    party.retainAll(scene.bots().keySet());
    var late = here.stream().filter(bot -> !has(bot)).toList();
    if (late.size() >= SECOND_WAVE || halted) party.addAll(late);
    sent = Math.max(sent, party.size());
    halted = party.size() < sent * rules.haltBelow();
    var there = party.stream().anyMatch(bot -> inside(scene, bot));
    stalled = there && !halted ? 0 : stalled + seconds;
  }

  /** Whether {@code bot} is in a chunk it went to take. */
  private boolean inside(Scene scene, UUID bot) {
    var at = scene.bots().get(bot);
    return order.tile().equals(at) || aside.filter(tile -> tile.equals(at)).isPresent();
  }

  /** Whether it is getting nowhere. */
  boolean stalled() {
    return stalled >= STALLED_SECONDS || lasted >= PATIENCE_SECONDS;
  }

  /** Whether it has lost too many to go on, in a squad that is {@code strength} when whole. */
  boolean beaten(int strength) {
    return party.size() < Math.max(strength, sent) * rules.retreatBelow();
  }

  List<UUID> bots() {
    return List.copyOf(party);
  }

  /**
   * What those who went do now.
   *
   * @param halt where they stand when they are halted before any of them is in the chunk
   */
  List<Task> tasks(Scene scene, Tile halt) {
    var tasks = new ArrayList<Task>();
    var going = bots();
    if (going.isEmpty()) return tasks;
    if (halted) {
      tasks.add(new Task(order, Job.HOLD, stand(scene, halt), going));
      return tasks;
    }
    var first = aside.isPresent() ? Math.ceilDiv(going.size(), 2) : going.size();
    tasks.add(new Task(order, Job.TAKE, order.tile(), going.subList(0, first)));
    if (first < going.size()) {
      tasks.add(new Task(order, Job.TAKE, aside.orElseThrow(), going.subList(first, going.size())));
    }
    return tasks;
  }

  /** Where it stands when halted: in the chunk it is after, if any of it got there. */
  private Tile stand(Scene scene, Tile halt) {
    var inside = party.stream().anyMatch(bot -> order.tile().equals(scene.bots().get(bot)));
    return inside ? order.tile() : halt;
  }
}
