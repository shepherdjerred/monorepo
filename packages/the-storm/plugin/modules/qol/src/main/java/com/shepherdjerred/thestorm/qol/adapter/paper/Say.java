package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;

/** Sends house-style messages. Labels are fixed UI text. */
final class Say {

  static final String GRAVES = QolCopy.labelGraves();
  static final String COMBAT = QolCopy.labelCombat();
  static final String SLEEP = QolCopy.labelSleep();
  static final String SORT = QolCopy.labelSort();
  static final String STORM = QolCopy.labelStorm();
  static final String BEACON = QolCopy.labelBeacon();

  private Say() {}

  static void info(Audience to, String label, String message) {
    to.sendMessage(HouseStyle.info(label, Component.text(message)));
  }

  static void success(Audience to, String label, String message) {
    to.sendMessage(HouseStyle.success(label, Component.text(message)));
  }

  static void error(Audience to, String label, String message) {
    to.sendMessage(HouseStyle.error(label, Component.text(message)));
  }
}
