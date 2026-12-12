package com.shepherdjerred.thestorm.titles.domain;

import java.time.ZoneId;
import java.util.List;

/**
 * Repository-owned {@code plugins/TheStorm/titles.yml}.
 *
 * @param timezone IANA zone that unlock dates are shown in
 * @param granted titles given by quests and seasonal events, in menu order
 */
public record TitlesConfig(String timezone, List<GrantedTitle> granted) {

  public TitlesConfig {
    ZoneId.of(timezone);
    granted = List.copyOf(granted);
  }

  public ZoneId zone() {
    return ZoneId.of(timezone);
  }

  public TitleCatalog catalog() {
    return TitleCatalog.of(granted);
  }
}
