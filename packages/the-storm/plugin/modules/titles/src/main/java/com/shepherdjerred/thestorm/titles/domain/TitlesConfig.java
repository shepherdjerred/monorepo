package com.shepherdjerred.thestorm.titles.domain;

import java.time.ZoneId;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * Repository-owned {@code plugins/TheStorm/titles.yml}.
 *
 * @param timezone IANA zone that unlock dates are shown in
 */
public record TitlesConfig(String timezone, @Nullable List<GrantedTitle> granted) {

  public TitlesConfig {
    ZoneId.of(timezone);
    granted = granted == null ? List.of() : List.copyOf(granted);
  }

  public TitlesConfig(String timezone) {
    this(timezone, List.of());
  }

  public ZoneId zone() {
    return ZoneId.of(timezone);
  }
}
