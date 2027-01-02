package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Troop;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Dials;
import com.shepherdjerred.thestorm.landmarks.domain.step.Guards;
import com.shepherdjerred.thestorm.landmarks.domain.step.Halls;
import com.shepherdjerred.thestorm.landmarks.domain.step.Reach;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/**
 * A task in every room. A wrong answer wakes the guards of the room, and nothing can be answered
 * while one of them lives.
 */
public final class RoomsStage implements Stage {
  private static final class Room {
    private final Spot middle;
    private final List<Spot> guards;
    private final Gate gate;
    private final Task task;
    private boolean solved;

    Room(Spot middle, List<Spot> guards, Gate gate, Task task) {
      this.middle = middle;
      this.guards = guards;
      this.gate = gate;
      this.task = task;
    }
  }

  /** What all kinds of rooms have in common. */
  private record Setup(String id, Reach reach, Guards guards) {}

  private final Setup setup;
  private final Scene scene;
  private final Troop troop;
  private final List<Room> rooms = new ArrayList<>();

  /** How often guards have come. */
  private int wakes;

  private RoomsStage(Setup setup, Scene scene) {
    this.setup = setup;
    this.scene = scene;
    var range = Troop.Range.of(at -> rooms.stream().anyMatch(room -> in(room, at)));
    troop = new Troop(setup.guards().mobs(), range, scene);
    scene.title(Texts.STEPS.of(setup.id()), Texts.STEP_HINTS.of(setup.id()));
  }

  /** Rooms with a puzzle in each. */
  public static RoomsStage of(Rooms rules, Scene scene) {
    var guards = rules.rules().guards();
    var stage = new RoomsStage(new Setup(rules.id(), rules.reach(), guards), scene);
    var puzzles = new Puzzles(rules, scene);
    for (var kind : rules.tasks()) stage.add(kind.spot(), at -> puzzles.set(kind, at));
    return stage;
  }

  /** Halls with nothing but guards. */
  public static RoomsStage of(Halls rules, Scene scene) {
    var stage = new RoomsStage(new Setup(rules.id(), rules.reach(), rules.guards()), scene);
    stage.add(Halls.HALL, _ -> new GuardsTask());
    return stage;
  }

  /** One room with rings to turn. */
  public static RoomsStage of(Dials rules, Scene scene) {
    var stage = new RoomsStage(new Setup(rules.id(), rules.reach(), rules.guards()), scene);
    stage.add(Dials.MIDDLE, _ -> new DialsTask(rules, scene));
    return stage;
  }

  private void add(String centre, Function<Spot, Task> task) {
    for (var middle : scene.spots().all(centre)) {
      var guards = scene.spots().near(Guards.SPOT, middle, setup.reach());
      var gate = new Gate(scene.spots().near(Halls.GATE, middle, setup.reach()), scene);
      rooms.add(new Room(middle, guards, gate, task.apply(middle)));
    }
  }

  private boolean in(Room room, Spot at) {
    return setup.reach().holds(room.middle, at);
  }

  @Override
  public void tick() {
    troop.tick();
    for (var room : rooms) {
      if (room.solved) continue;
      room.gate.tick();
      var inside = scene.fighters().stream().filter(player -> in(room, Scene.at(player))).toList();
      if (inside.isEmpty() || troop.size() > 0) room.task.hide();
      else answer(room, inside);
    }
    if (!scene.beat(40)) return;
    if (troop.size() > 0) scene.hint(LandmarksCopy.roomsGuards(), NamedTextColor.RED);
    else guide();
  }

  private void answer(Room room, List<Player> inside) {
    switch (room.task.tick(inside)) {
      case OPEN -> {
        // They are still at it.
      }
      case WAKE -> {
        room.task.hide();
        var guards = setup.guards();
        guards.wake(wakes++).forEach((mob, count) -> troop.bring(mob, count, room.guards));
        scene.title(room.task.alarm(), LandmarksCopy.roomsGuards());
        scene.sound(room.middle, Sound.ENTITY_EVOKER_PREPARE_SUMMON, 0.8F);
      }
      case SOLVED -> {
        room.solved = true;
        room.task.hide();
        room.gate.open();
        scene.title(LandmarksCopy.roomsSolved(), LandmarksCopy.roomsBar(solved(), rooms.size()));
        scene.sound(room.middle, Sound.BLOCK_ENCHANTMENT_TABLE_USE, 1);
      }
    }
  }

  /** Tells those who are in no open room where to go. */
  private void guide() {
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (rooms.stream().noneMatch(room -> !room.solved && in(room, at))) {
        scene.hint(player, Texts.STEP_HINTS.of(setup.id()), NamedTextColor.YELLOW);
      }
    }
  }

  private int solved() {
    return (int) rooms.stream().filter(room -> room.solved).count();
  }

  @Override
  public boolean done() {
    return troop.size() == 0 && solved() == rooms.size();
  }

  @Override
  public void stop() {
    for (var room : rooms) {
      room.task.hide();
      room.gate.open();
    }
    troop.stop();
  }

  @Override
  public Status status() {
    if (troop.size() > 0) {
      return new Status(LandmarksCopy.roomsAwake(troop.size()), 1, BossBar.Color.RED);
    }
    var done = rooms.stream().mapToDouble(room -> room.solved ? 1 : room.task.progress()).sum();
    var title =
        rooms.stream()
            .filter(room -> !room.solved)
            .findFirst()
            .flatMap(room -> room.task.bar())
            .orElseGet(() -> LandmarksCopy.roomsBar(solved(), rooms.size()));
    return new Status(title, done / rooms.size(), BossBar.Color.YELLOW);
  }
}
