package com.shepherdjerred.thestorm.qol.domain.grave;

import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import com.shepherdjerred.thestorm.qol.domain.text.DurationText;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;

/**
 * The two lines floating above a grave: whose it is, and who may open it for how long.
 *
 * <p>The label only changes when something happens near the grave, so its times count whole
 * minutes, rounded up, and never show seconds that would sit stale above the grave.
 *
 * @param title {@code ☠ Alice's grave}
 * @param status who may open it now, such as {@code Owner only · unlocks in 1h 40m}
 * @param state which status the second line describes, for its colour
 */
public record GraveLabel(String title, String status, State state) {

  /** What the status line says. */
  public enum State {
    /** Only the owner may open the grave. */
    LOCKED,
    /** Anyone may open the grave. */
    OPEN,
    /** The grave is due to break open. */
    EXPIRED
  }

  public GraveLabel {
    if (title.isBlank() || status.isBlank()) {
      throw new IllegalArgumentException("a grave label needs both lines");
    }
  }

  /** The label for {@code grave} at {@code now}. */
  public static GraveLabel of(Grave grave, GravePolicy policy, Instant now) {
    var title = QolCopy.gravesLabelTitle(grave.ownerName());
    return switch (policy.status(grave, now)) {
      case GravePolicy.Status.Locked(var remaining) ->
          new GraveLabel(title, QolCopy.gravesLabelLocked(minutes(remaining)), State.LOCKED);
      case GravePolicy.Status.Open(var remaining) ->
          new GraveLabel(title, QolCopy.gravesLabelOpen(minutes(remaining)), State.OPEN);
      case GravePolicy.Status.Expired() ->
          new GraveLabel(title, QolCopy.gravesLabelExpired(), State.EXPIRED);
    };
  }

  /** {@code remaining} rounded up to whole minutes: "40m", "1h 40m", "6d 22h". */
  static String minutes(Duration remaining) {
    var whole = remaining.truncatedTo(ChronoUnit.MINUTES);
    var rounded = whole.equals(remaining) ? whole : whole.plusMinutes(1);
    return DurationText.of(rounded);
  }
}
