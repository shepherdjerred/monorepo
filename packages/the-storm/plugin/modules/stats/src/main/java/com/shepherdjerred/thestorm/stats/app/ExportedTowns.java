package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.stats.domain.TownKind;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import java.util.List;

/** Which towns the public town directory lists. */
public final class ExportedTowns {

  private ExportedTowns() {}

  /**
   * {@code directory} without towns in historical custody, which are kept from older maps and have
   * no members until staff assign a mayor, whether or not they hold land. Only the exported
   * directory drops them: Stargate networks still take their town's name from the full list.
   */
  public static List<TownAnalyticsRead.TownDirectoryEntry> current(
      List<TownAnalyticsRead.TownDirectoryEntry> directory) {
    return directory.stream().filter(town -> isCurrent(town.kind())).toList();
  }

  /** Whether a town of this stored kind is listed: every kind but historical custody. */
  public static boolean isCurrent(String kind) {
    return TownKind.normalize(kind) != TownKind.HERITAGE;
  }
}
