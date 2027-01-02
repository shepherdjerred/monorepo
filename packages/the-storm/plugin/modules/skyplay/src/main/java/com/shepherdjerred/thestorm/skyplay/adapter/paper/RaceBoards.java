package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Interaction;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;

/**
 * The boards at the starts: the fastest times of a course, and a click to race. They are not saved
 * with the world; each is put up whenever its place is loaded.
 */
final class RaceBoards implements Listener {

  private static final float WIDTH = 2.5f;
  private static final float HEIGHT = 2.5f;

  private record Board(TextDisplay text, Interaction touch) {
    boolean stands() {
      return text.isValid() && touch.isValid();
    }

    void remove() {
      text.remove();
      touch.remove();
    }
  }

  private final List<Course> courses;
  private final Standings standings;
  private final RaceDesk desk;
  private final Map<String, Board> boards = new HashMap<>();

  RaceBoards(List<Course> courses, Standings standings, RaceDesk desk) {
    this.courses = courses;
    this.standings = standings;
    this.desk = desk;
  }

  /** Puts up and rewrites the boards of {@code world}, where it is loaded. */
  void refresh(Server server, String world) {
    var skylands = server.getWorld(world);
    if (skylands == null || !standings.loaded()) {
      return;
    }
    for (var course : courses) {
      var board = boards.get(course.id());
      if (board != null && !board.stands()) {
        board.remove();
        boards.remove(course.id());
        board = null;
      }
      if (board == null && Places.location(skylands, course.start().board()).isChunkLoaded()) {
        board = raise(skylands, course);
        boards.put(course.id(), board);
      }
      if (board != null) {
        write(board.text(), course);
      }
    }
  }

  private static Board raise(World world, Course course) {
    var foot = Places.location(world, course.start().board());
    return new Board(
        world.spawn(
            foot.clone().add(0, 0.6, 0),
            TextDisplay.class,
            text -> {
              text.setPersistent(false);
              text.setBillboard(Display.Billboard.VERTICAL);
              text.setBrightness(new Display.Brightness(15, 15));
            }),
        world.spawn(
            foot,
            Interaction.class,
            touch -> {
              touch.setPersistent(false);
              touch.setInteractionWidth(WIDTH);
              touch.setInteractionHeight(HEIGHT);
              touch.setResponsive(true);
            }));
  }

  private void write(TextDisplay board, Course course) {
    var text = text(course);
    if (!text.equals(board.text())) {
      board.text(text);
    }
  }

  private Component text(Course course) {
    var lines = new ArrayList<Component>();
    lines.add(Component.text(course.name(), NamedTextColor.GOLD, TextDecoration.BOLD));
    var fastest = standings.lines(course);
    if (fastest.isEmpty()) {
      lines.add(Component.text(SkyplayCopy.raceMenuNobody(), NamedTextColor.GRAY));
    }
    fastest.forEach(time -> lines.add(Component.text(time)));
    lines.add(Component.text(SkyplayCopy.raceBoardFly(), NamedTextColor.GREEN));
    return Component.join(JoinConfiguration.newlines(), lines);
  }

  @EventHandler(ignoreCancelled = true)
  void onTouch(PlayerInteractEntityEvent event) {
    if (event.getHand() == EquipmentSlot.HAND && isBoard(event.getRightClicked())) {
      event.setCancelled(true);
      desk.open(event.getPlayer());
    }
  }

  private boolean isBoard(Entity entity) {
    return boards.values().stream().anyMatch(board -> board.touch().equals(entity));
  }

  void clear() {
    boards.values().forEach(Board::remove);
    boards.clear();
  }
}
