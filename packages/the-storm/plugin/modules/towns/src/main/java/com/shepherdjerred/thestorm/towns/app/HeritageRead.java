package com.shepherdjerred.thestorm.towns.app;

import java.util.List;
import java.util.UUID;

/**
 * A player's towns, past and present, for modules that greet or reward returning players. Reads the
 * loaded towns state and the heritage catalog, without database or file I/O. Call only on Paper's
 * main thread; hop there with {@code Scheduler.mainThread()} from any other thread.
 */
public interface HeritageRead {

  /** What {@code player} owns now and which historical towns name them as a proven builder. */
  PlayerTowns townsOf(UUID player);

  /**
   * A town as players see it.
   *
   * @param id stable town id
   * @param name the name commands take, such as {@code /town info <name>}
   * @param displayName the public directory name, which may contain spaces
   */
  record TownRef(UUID id, String name, String displayName) {}

  /**
   * A player's towns.
   *
   * @param owned towns (not camps) the player is mayor of now; at most one, since a player belongs
   *     to one town at a time
   * @param reclaimable towns still in historical staff custody whose heritage site lists the player
   *     among its proven editors, so staff can verify a reclaim against the archive
   */
  record PlayerTowns(List<TownRef> owned, List<TownRef> reclaimable) {

    public PlayerTowns {
      owned = List.copyOf(owned);
      reclaimable = List.copyOf(reclaimable);
    }
  }
}
