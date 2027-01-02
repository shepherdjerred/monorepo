package com.shepherdjerred.thestorm.towns.domain.area;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import java.util.Locale;
import java.util.Optional;

/**
 * The message for walking, teleporting or respawning from one area into another. Every line starts
 * with what the player left or entered, so they read the same in chat and on the action bar:
 *
 * <ul>
 *   <li>{@code Entering Spawn · safe zone}
 *   <li>{@code Leaving Ashford (town) · Wilderness}
 *   <li>{@code Leaving Ashford (town) · Entering Brookfield (town)}
 * </ul>
 */
public final class AreaTransition {

  static final String SEPARATOR = TownsCopy.areaSeparator();

  private AreaTransition() {}

  /** What to say on moving from {@code from} to {@code to}; nothing when they are the same area. */
  public static Optional<AreaNotice> between(Area from, Area to) {
    if (from.key().equals(to.key())) {
      return Optional.empty();
    }
    if (to.isWilderness()) {
      var leaving = TownsCopy.areaLeaving(from.label());
      return Optional.of(
          new AreaNotice(TownsCopy.areaTransitionPair(leaving, to.name()), to.name(), leaving));
    }
    var tag = to.tag().map(value -> SEPARATOR + value).orElse("");
    var entering = TownsCopy.areaEntering(to.label(), tag);
    var line =
        from.isWilderness()
            ? entering
            : TownsCopy.areaTransitionPair(TownsCopy.areaLeaving(from.label()), entering);
    var subtitle =
        from.kind() == Area.Kind.ARENA
            ? TownsCopy.areaLeaving(from.label())
            : to.tag().map(AreaTransition::capitalize).orElseGet(to::noun);
    return Optional.of(new AreaNotice(line, to.name(), subtitle));
  }

  private static String capitalize(String text) {
    return text.substring(0, 1).toUpperCase(Locale.ROOT) + text.substring(1);
  }
}
