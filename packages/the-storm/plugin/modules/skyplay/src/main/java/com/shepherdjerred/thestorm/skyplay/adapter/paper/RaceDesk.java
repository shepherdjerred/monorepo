package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.ui.menu.MenuButton;
import com.shepherdjerred.thestorm.core.ui.menu.MenuPage;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** The list of courses, with the fastest times and the way to start. */
final class RaceDesk {

  private static final int ROWS = 3;

  private final List<Course> courses;
  private final Races races;
  private final Standings standings;
  private final Menus menus;

  RaceDesk(List<Course> courses, Races races, Standings standings, Menus menus) {
    this.courses = courses;
    this.races = races;
    this.standings = standings;
    this.menus = menus;
  }

  void open(Player player) {
    var page = MenuPage.builder(Component.text(SkyplayCopy.raceMenuTitle()), ROWS);
    var slot = MenuPage.WIDTH + (MenuPage.WIDTH - courses.size()) / 2;
    for (var course : courses) {
      var here = Races.atStart(player, course);
      var title = Component.text(course.name(), NamedTextColor.GOLD);
      var lore = lore(player, course, here);
      var icon =
          here
              ? MenuButton.glowing(Material.ELYTRA, title, lore)
              : MenuButton.icon(Material.ELYTRA, title, lore);
      page.set(
          slot++,
          MenuButton.of(
              icon,
              (who, _) -> {
                who.closeInventory();
                races.join(who, course);
              }));
    }
    menus.open(player, page.build());
  }

  private List<Component> lore(Player player, Course course, boolean here) {
    var lore = new ArrayList<Component>();
    var board = course.start().board();
    lore.add(
        line(
            SkyplayCopy.raceMenuLength(Math.round(course.length()), course.rings().size()),
            NamedTextColor.GRAY));
    lore.add(
        line(
            SkyplayCopy.raceMenuStart(Math.round(board.x()), Math.round(board.z())),
            NamedTextColor.GRAY));
    lore.add(Component.empty());
    var fastest = standings.lines(course);
    lore.add(
        line(
            fastest.isEmpty() ? SkyplayCopy.raceMenuNobody() : SkyplayCopy.raceMenuFastest(),
            NamedTextColor.YELLOW));
    fastest.forEach(time -> lore.add(line(time, NamedTextColor.WHITE)));
    standings
        .of(player.getUniqueId(), course)
        .ifPresent(best ->
            lore.add(
                line(SkyplayCopy.raceMenuYours(BestTime.text(best.time())), NamedTextColor.AQUA)));
    if (here) {
      lore.add(Component.empty());
      lore.add(line(SkyplayCopy.raceMenuFly(), NamedTextColor.GREEN));
    }
    return List.copyOf(lore);
  }

  private static Component line(String text, NamedTextColor color) {
    return Component.text(text, color)
        .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE);
  }
}
