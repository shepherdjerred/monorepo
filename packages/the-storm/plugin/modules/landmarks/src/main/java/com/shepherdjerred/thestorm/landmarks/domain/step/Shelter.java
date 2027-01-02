package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.util.List;

/** Who the wind cannot reach. */
public final class Shelter {
  /** Half the width of the still air behind a post. */
  static final double WIDTH = 1.9;

  /** How far behind a post the air is still. */
  static final double LENGTH = 4.5;

  private Shelter() {}

  /** Whether one of the posts stands right between the wind and a player. */
  public static boolean behind(Spot wind, Spot who, List<Spot> posts) {
    var far = wind.flat(who);
    if (far < 1e-6) return false;
    var ux = (who.x() - wind.x()) / far;
    var uz = (who.z() - wind.z()) / far;
    for (var post : posts) {
      var px = post.x() - wind.x();
      var pz = post.z() - wind.z();
      var along = px * ux + pz * uz;
      var aside = Math.abs(px * uz - pz * ux);
      if (along > 0 && along < far && far - along <= LENGTH && aside <= WIDTH) return true;
    }
    return false;
  }
}
