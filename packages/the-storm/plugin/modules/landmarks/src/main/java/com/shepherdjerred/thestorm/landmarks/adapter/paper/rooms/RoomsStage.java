package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Troop;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Echo;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Marks;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Riddle;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.List;
import java.util.Random;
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
    private final Task task;
    private boolean solved;

    Room(Spot middle, List<Spot> guards, Task task) {
      this.middle = middle;
      this.guards = guards;
      this.task = task;
    }
  }

  private final Rooms rules;
  private final Scene scene;
  private final Troop troop;
  private final List<Room> rooms = new ArrayList<>();
  private final Deque<String> riddles = new ArrayDeque<>();

  public RoomsStage(Rooms rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
    for (var task : rules.tasks()) {
      for (var middle : scene.spots().all(task.spot())) rooms.add(room(task, middle));
    }
    if (rooms.isEmpty()) throw new IllegalStateException("no room for the step " + rules.id());
    var range = Troop.Range.of(at -> rooms.stream().anyMatch(room -> in(room, at)));
    troop = new Troop(rules.rules().guards().mobs(), range, scene);
    scene.title(Texts.STEPS.of(rules.id()), Texts.STEP_HINTS.of(rules.id()));
  }

  private Room room(Rooms.Task kind, Spot middle) {
    var puzzle = rules.rules().puzzle();
    var marks = new Marks(near(Rooms.MARK, middle), puzzle.stand());
    var task =
        switch (kind) {
          case RIDDLE -> new RiddleTask(scene, middle, marks, this::riddle);
          case ECHO ->
              new EchoTask(
                  scene,
                  marks,
                  new Echo(puzzle.notes(), marks.spots().size(), scene.random()),
                  puzzle.note());
        };
    return new Room(middle, near(Rooms.GUARD, middle), task);
  }

  private List<Spot> near(String name, Spot middle) {
    return scene.spots().all(name).stream()
        .filter(spot -> rules.reach().holds(middle, spot))
        .toList();
  }

  /** None comes again before all have been asked. */
  private Riddle riddle() {
    if (riddles.isEmpty()) {
      var all = new ArrayList<>(LandmarksCopy.roomsRiddles());
      Collections.shuffle(all, Random.from(scene.random()));
      riddles.addAll(all);
    }
    return Riddle.parse(riddles.remove(), scene.random());
  }

  private boolean in(Room room, Spot at) {
    return rules.reach().holds(room.middle, at);
  }

  @Override
  public void tick() {
    troop.tick();
    for (var room : rooms) {
      if (room.solved) continue;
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
      case WRONG -> {
        room.task.hide();
        rules.rules().guards().wake().forEach((mob, count) -> troop.bring(mob, count, room.guards));
        scene.title(LandmarksCopy.roomsWrong(), LandmarksCopy.roomsGuards());
        scene.sound(room.middle, Sound.ENTITY_EVOKER_PREPARE_SUMMON, 0.8F);
      }
      case SOLVED -> {
        room.solved = true;
        room.task.hide();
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
        scene.hint(player, Texts.STEP_HINTS.of(rules.id()), NamedTextColor.YELLOW);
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
    rooms.forEach(room -> room.task.hide());
    troop.stop();
  }

  @Override
  public Status status() {
    if (troop.size() > 0) {
      return new Status(LandmarksCopy.roomsAwake(troop.size()), 1, BossBar.Color.RED);
    }
    var done = rooms.stream().mapToDouble(room -> room.solved ? 1 : room.task.progress()).sum();
    return new Status(
        LandmarksCopy.roomsBar(solved(), rooms.size()), done / rooms.size(), BossBar.Color.YELLOW);
  }
}
