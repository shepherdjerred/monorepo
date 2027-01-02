package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import java.util.List;
import org.bukkit.entity.Player;

/** A hall whose guards come as soon as somebody enters. Beating them is all there is to do. */
final class GuardsTask implements Task {
  private boolean woken;

  /** Only called while no guard lives: the second time, they are beaten. */
  @Override
  public Result tick(List<Player> inside) {
    if (woken) return Result.SOLVED;
    woken = true;
    return Result.WAKE;
  }

  @Override
  public void hide() {
    // It shows nothing of its own.
  }

  @Override
  public String alarm() {
    return LandmarksCopy.roomsGarrison();
  }
}
