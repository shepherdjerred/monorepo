package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.config.Messages;
import com.shepherdjerred.thestorm.arena.domain.game.GameError;
import com.shepherdjerred.thestorm.arena.domain.game.Notice;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;

/** Renders the arena's messages in the house style. */
final class Texts {

  static final String LABEL = ArenaCopy.label();

  private final Messages messages;

  Texts(Messages messages) {
    this.messages = messages;
  }

  void notice(Audience to, Notice notice) {
    var text = Component.text(messages.render(notice));
    to.sendMessage(
        switch (notice.kind().mood()) {
          case GOOD -> HouseStyle.success(LABEL, text);
          case BAD -> HouseStyle.error(LABEL, text);
          case NEUTRAL -> HouseStyle.info(LABEL, text);
        });
  }

  static void info(Audience to, String text) {
    to.sendMessage(HouseStyle.info(LABEL, Component.text(text)));
  }

  static void info(Audience to, Component text) {
    to.sendMessage(HouseStyle.info(LABEL, text));
  }

  static void weaponLimit(Audience to) {
    info(to, ArenaCopy.survivalItemWeaponLimit());
  }

  static void error(Audience to, String text) {
    to.sendMessage(HouseStyle.error(LABEL, Component.text(text)));
  }

  static void error(Audience to, GameError error) {
    error(to, describe(error));
  }

  /** The fixed wording for a refusal. */
  static String describe(GameError error) {
    return switch (error) {
      case ALREADY_JOINED -> ArenaCopy.errorAlreadyJoined();
      case IN_PROGRESS -> ArenaCopy.errorInProgress();
      case FULL -> ArenaCopy.errorFull();
      case NOT_A_MEMBER -> ArenaCopy.errorNotAMember();
      case NOT_IN_LOBBY -> ArenaCopy.errorNotInLobby();
      case UNKNOWN_CLASS -> ArenaCopy.errorUnknownClass();
      case CLASS_LOCKED -> ArenaCopy.errorClassLocked();
      case NO_CLASS -> ArenaCopy.errorNoClass();
      case NOTHING_TO_START -> ArenaCopy.errorNothingToStart();
      case PREPARING -> ArenaCopy.errorPreparing();
      case UNAVAILABLE -> ArenaCopy.errorUnavailable();
    };
  }
}
