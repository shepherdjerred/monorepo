package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;

/** Draws a planned world without a server. */
public final class Pictures {
  private final Isles isles;

  public Pictures(Isles isles) {
    this.isles = isles;
  }

  /** The whole world from above. */
  public BufferedImage map() {
    return MapPicture.draw(isles);
  }

  /**
   * A view of one place.
   *
   * @param textures directory with a client's block textures
   * @param shot x, y and z of the place, the compass direction in radians, the distance, and the
   *     pitch in degrees
   */
  public BufferedImage look(Path textures, List<Double> shot) throws IOException {
    var at = new Vec(shot.get(0), shot.get(1), shot.get(2));
    var view = new View.Shot(at, shot.get(3), shot.get(4), shot.get(5));
    return View.draw(isles, new Colors(textures), view);
  }

  /**
   * A box of blocks as text, which the structure tool can draw with real textures.
   *
   * @param box the lowest x, y and z, then the size along each
   */
  public String sample(List<Integer> box) {
    return Sample.write(
        isles,
        new Spot(box.get(0), box.get(1), box.get(2)),
        new Spot(box.get(3), box.get(4), box.get(5)));
  }
}
