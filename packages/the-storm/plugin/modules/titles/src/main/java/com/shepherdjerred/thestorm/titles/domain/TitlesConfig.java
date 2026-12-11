package com.shepherdjerred.thestorm.titles.domain;

import java.time.ZoneId;

/**
 * Repository-owned {@code plugins/TheStorm/titles.yml}.
 *
 * @param timezone IANA zone that unlock dates are shown in
 */
public record TitlesConfig(String timezone) {

  public TitlesConfig {
    ZoneId.of(timezone);
  }

  public ZoneId zone() {
    return ZoneId.of(timezone);
  }
}
