package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.core.boss.Point;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;

/** Between this module's points and those of the shared boss rules. */
public final class Places {

  private Places() {}

  public static Point boss(Spot at) {
    return new Point(at.x(), at.y(), at.z());
  }
}
