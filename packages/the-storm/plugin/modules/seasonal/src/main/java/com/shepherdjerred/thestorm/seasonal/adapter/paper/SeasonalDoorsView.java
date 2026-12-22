package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.time.LocalDate;
import java.util.Set;
import org.bukkit.command.CommandSender;

/** Formats {@code /seasonal doors} landmark clues without exposing raw world coordinates. */
final class SeasonalDoorsView {

  private SeasonalDoorsView() {}

  static void show(
      CommandSender sender,
      SeasonalRuntime.Active<Activity.Doors> active,
      Set<Integer> visited,
      LocalDate today) {
    var activity = active.activity();
    var doors = activity.doors();
    var schedule = activity.schedule();
    var occurrence = active.running().occurrence();
    var title = active.title();
    SeasonalText.success(
        sender, title, SeasonalCopy.doorListHeader(activity.name(), visited.size(), doors.size()));
    for (var i = 0; i < doors.size(); i++) {
      var door = doors.get(i);
      var label = door.displayLabel(i + 1);
      var clue = door.hint().isBlank() ? "Explore Spawn to find this door!" : door.hint();
      String line;
      if (schedule instanceof DoorSchedule.Advent) {
        if (visited.contains(i)) {
          line = SeasonalCopy.doorListOpened(i + 1, label);
        } else if (DoorRules.unlocked(schedule, occurrence, i, today)) {
          line = SeasonalCopy.doorListReady(i + 1, label, clue);
        } else {
          line =
              SeasonalCopy.doorListLocked(
                  i + 1, SeasonalText.day(DoorRules.opensOn(schedule, occurrence, i)), label);
        }
      } else {
        line =
            visited.contains(i)
                ? SeasonalCopy.doorListDailyOpened(label)
                : SeasonalCopy.doorListDailyReady(label, clue);
      }
      SeasonalText.info(sender, title, line);
    }
  }
}
