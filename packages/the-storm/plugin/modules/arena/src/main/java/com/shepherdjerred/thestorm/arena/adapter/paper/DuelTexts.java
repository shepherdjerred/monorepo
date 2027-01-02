package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;

final class DuelTexts {
  private DuelTexts() {}

  static void info(Audience viewer, String message) {
    info(viewer, Component.text(message));
  }

  static void info(Audience viewer, Component message) {
    viewer.sendMessage(HouseStyle.info(ArenaCopy.playLabel(), message));
  }

  static void error(Audience viewer, String message) {
    viewer.sendMessage(HouseStyle.error(ArenaCopy.playLabel(), Component.text(message)));
  }
}
