package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;

/** Sends house-style messages. Labels are fixed UI text. */
final class Say {

  static final String TELEPORT = EssentialsCopy.labelTeleport();
  static final String HOMES = EssentialsCopy.labelHomes();
  static final String WARPS = EssentialsCopy.labelWarps();
  static final String KITS = EssentialsCopy.labelKits();
  static final String AFK = EssentialsCopy.labelAfk();
  static final String MODERATION = EssentialsCopy.labelModeration();
  static final String WARNING = EssentialsCopy.labelWarning();
  static final String STORM = EssentialsCopy.labelStorm();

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
