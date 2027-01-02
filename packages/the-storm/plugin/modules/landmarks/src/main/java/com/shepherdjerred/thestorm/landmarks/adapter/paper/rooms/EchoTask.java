package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Echo;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Marks;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/** The marks light up one after the other, each with its own note. Players repeat them. */
final class EchoTask implements Task {
  /** After so long without a note from the players, the round is played again. */
  private static final Duration IDLE = Duration.ofSeconds(12);

  private static final List<Integer> COLORS = List.of(0xE5484D, 0x3E8BFF, 0x46C46B, 0xF2C230);
  private static final List<Float> PITCHES = List.of(0.7F, 0.94F, 1.26F, 1.68F);

  private final Scene scene;
  private final Marks marks;
  private final Echo echo;
  private final Duration note;

  /** The note that plays next; past the end it is the players' turn. */
  private int playing;

  private Instant next = Instant.MIN;

  EchoTask(Scene scene, Marks marks, Echo echo, Duration note) {
    this.scene = scene;
    this.marks = marks;
    this.echo = echo;
    this.note = note;
  }

  @Override
  public Result tick(List<Player> inside) {
    var now = scene.now();
    if (scene.beat(5)) {
      for (var k = 0; k < marks.spots().size(); k++) {
        scene.circle(marks.spots().get(k), Marks.SIZE, dust(k, 1));
      }
    }
    // Somebody who stands on a mark while it plays does not answer by accident.
    var rung = marks.look(inside.stream().map(Scene::at).toList(), now);
    if (playing < echo.notes().size()) {
      play(now);
      return Result.OPEN;
    }
    if (rung.isPresent()) return ring(rung.getAsInt(), now);
    if (!now.isBefore(next)) listen(now);
    else if (scene.beat(20)) scene.hint(LandmarksCopy.roomsRepeat(), NamedTextColor.GREEN);
    return Result.OPEN;
  }

  private void listen(Instant now) {
    playing = 0;
    next = now.plusSeconds(1);
    scene.hint(LandmarksCopy.roomsListen(), NamedTextColor.YELLOW);
  }

  private void play(Instant now) {
    if (now.isBefore(next)) return;
    light(echo.notes().get(playing));
    playing++;
    next = now.plus(playing < echo.notes().size() ? note : IDLE);
  }

  private Result ring(int mark, Instant now) {
    light(mark);
    next = now.plus(IDLE);
    return switch (echo.ring(mark)) {
      case RIGHT -> Result.OPEN;
      case ROUND -> {
        scene.sound(marks.spots().get(mark), Sound.ENTITY_PLAYER_LEVELUP, 1.6F);
        listen(now.plusSeconds(1));
        yield Result.OPEN;
      }
      case WRONG -> {
        scene.sound(marks.spots().get(mark), Sound.BLOCK_NOTE_BLOCK_DIDGERIDOO, 0.6F);
        listen(now);
        yield Result.WAKE;
      }
      case DONE -> Result.SOLVED;
    };
  }

  private static Particle.DustOptions dust(int mark, float size) {
    return new Particle.DustOptions(Color.fromRGB(COLORS.get(mark)), size);
  }

  /** A column of light over the mark, and its note. */
  private void light(int mark) {
    var at = marks.spots().get(mark);
    for (var up = 0.0; up < 3.2; up += 0.2) {
      scene
          .world()
          .spawnParticle(
              Particle.DUST, at.x(), at.y() + up, at.z(), 6, 0.35, 0.05, 0.35, 0, dust(mark, 2.4F));
    }
    scene.sound(at, Sound.BLOCK_NOTE_BLOCK_BELL, PITCHES.get(mark));
  }

  @Override
  public String alarm() {
    return LandmarksCopy.roomsWrong();
  }

  @Override
  public void hide() {
    playing = echo.notes().size();
    next = Instant.MIN;
  }

  @Override
  public double progress() {
    return echo.progress();
  }
}
