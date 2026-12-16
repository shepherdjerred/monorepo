package com.shepherdjerred.thestorm.snd.adapter.content;

import com.shepherdjerred.thestorm.snd.domain.kit.KitSpec;
import java.util.List;
import java.util.Optional;

/**
 * Everything the module loads at enable.
 *
 * @param config {@code snd.yml}
 * @param kits the kits, as the kit book and {@code kits.yml} agree on them
 * @param maps every map, in id order
 * @param lobby the lobby players wait in, in its own world, with one alcove per kit
 */
public record SndContent(
    SndConfig config, List<KitSpec> kits, List<LoadedMap> maps, LoadedLobby lobby) {

  public SndContent {
    kits = List.copyOf(kits);
    maps = List.copyOf(maps);
    ContentChecks.validate(maps.stream().map(LoadedMap::definition).toList(), kits, lobby);
  }

  public Optional<LoadedMap> map(String id) {
    return maps.stream().filter(map -> map.id().equals(id)).findFirst();
  }
}
