package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Marks;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Riddle;
import java.util.List;
import java.util.function.Supplier;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/** A question hangs in the middle of the room, and an answer over each mark. */
final class RiddleTask implements Task {
  private static final Particle.DustOptions RING =
      new Particle.DustOptions(Color.fromRGB(0xFFD36B), 1.2F);
  private static final int AGAIN = 40;

  private final Scene scene;
  private final Spot middle;
  private final Marks marks;
  private final Supplier<Riddle> riddles;
  private final Labels labels;
  private Riddle riddle;

  /**
   * Asks its first riddle.
   *
   * @param riddles gives another riddle each time
   */
  RiddleTask(Scene scene, Spot middle, Marks marks, Supplier<Riddle> riddles) {
    this.scene = scene;
    this.middle = middle;
    this.marks = marks;
    this.riddles = riddles;
    labels = new Labels(scene);
    riddle = riddles.get();
  }

  @Override
  public Result tick(List<Player> inside) {
    if (labels.empty()) show();
    if (scene.beat(AGAIN)) {
      inside.forEach(player -> scene.hint(player, riddle.question(), NamedTextColor.YELLOW));
    }
    if (scene.beat(5)) marks.spots().forEach(mark -> scene.circle(mark, Marks.SIZE, RING));
    var answer = marks.look(inside.stream().map(Scene::at).toList(), scene.now());
    if (answer.isEmpty()) return Result.OPEN;
    hide();
    if (answer.getAsInt() == riddle.right()) return Result.SOLVED;
    scene.sound(marks.spots().get(answer.getAsInt()), Sound.BLOCK_NOTE_BLOCK_DIDGERIDOO, 0.6F);
    // Another one, so that nobody gets through by trying all four.
    riddle = riddles.get();
    return Result.WAKE;
  }

  private void show() {
    labels.show(middle.plus(0, 2.6, 0), riddle.question(), NamedTextColor.GOLD);
    for (var k = 0; k < marks.spots().size(); k++) {
      labels.show(
          marks.spots().get(k).plus(0, 2.1, 0), riddle.answers().get(k), NamedTextColor.WHITE);
    }
    scene.hint(LandmarksCopy.roomsRiddle(), NamedTextColor.YELLOW);
  }

  @Override
  public String alarm() {
    return LandmarksCopy.roomsWrong();
  }

  @Override
  public void hide() {
    labels.hide();
  }
}
