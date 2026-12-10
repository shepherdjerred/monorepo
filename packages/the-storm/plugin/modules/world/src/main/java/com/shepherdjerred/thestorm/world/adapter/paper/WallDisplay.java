package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.world.domain.CircleEdge;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** Sends one player a vanilla border of their own, or restores their world's border. */
interface WallDisplay {

  void show(Player player, CircleEdge.Wall wall);

  void clear(Player player);

  /**
   * Paper's per-player virtual border. It only changes what that client sees and collides with: the
   * world's own border still bounds chunks and deals damage.
   */
  static WallDisplay paper(Server server) {
    return new WallDisplay() {
      @Override
      public void show(Player player, CircleEdge.Wall wall) {
        var own = player.getWorld().getWorldBorder();
        var border = server.createWorldBorder();
        border.setCenter(wall.centerX(), wall.centerZ());
        border.setSize(wall.size());
        border.setWarningDistance(own.getWarningDistance());
        border.setWarningTimeTicks(own.getWarningTimeTicks());
        // A fresh border is sent whole, so the client never sees half of an update.
        player.setWorldBorder(border);
      }

      @Override
      public void clear(Player player) {
        player.setWorldBorder(null);
      }
    };
  }
}
