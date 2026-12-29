package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.domain.AcceptedMessage;
import com.shepherdjerred.thestorm.chat.domain.ChannelAccess;
import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatCopy;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.chat.domain.Durations;
import com.shepherdjerred.thestorm.chat.domain.ProfileError;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import java.util.List;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;

/** The chat module's replies, in the house style. */
final class Feedback {

  static final String LABEL = ChatCopy.label();

  private Feedback() {}

  static Component info(String message) {
    return HouseStyle.info(LABEL, Component.text(message));
  }

  static Component success(String message) {
    return HouseStyle.success(LABEL, Component.text(message));
  }

  static Component error(String message) {
    return HouseStyle.error(LABEL, Component.text(message));
  }

  /** Tells {@code player} their shouting was lowercased, if it was. */
  static void noticeCalmed(Audience player, AcceptedMessage message, String notice) {
    if (message.calmed()) {
      player.sendMessage(info(notice));
    }
  }

  static Component denials(List<ChatDenial> denials) {
    return Component.join(
        JoinConfiguration.newlines(),
        denials.stream().map(denial -> error(describe(denial))).toList());
  }

  static String describe(ChatDenial denial) {
    return switch (denial) {
      case ChatDenial.Blank() -> ChatCopy.denialBlank();
      case ChatDenial.TooLong(var max) -> ChatCopy.denialTooLong(max);
      case ChatDenial.Undeliverable() -> ChatCopy.denialUndeliverable();
      case ChatDenial.ToSelf() -> ChatCopy.denialToSelf();
      case ChatDenial.Repeated(var retryAfter) ->
          ChatCopy.denialRepeated(Durations.format(retryAfter));
      case ChatDenial.Muted(var remaining, var reason) ->
          ChatCopy.denialMuted(Durations.format(remaining), reason);
      case ChatDenial.NoAccess(var channel, var access) -> describe(channel, access);
    };
  }

  static String describe(ChannelKey channel, ChannelAccess access) {
    return switch (access) {
      case GRANTED -> ChatCopy.channelGranted(channel.displayName());
      case NO_PERMISSION -> ChatCopy.channelNoPermission(channel.displayName());
      case UNAVAILABLE ->
          switch (channel) {
            case TEAM, DEAD -> ChatCopy.channelMatchOnly(channel.displayName());
            case NATION -> ChatCopy.channelNationsUnavailable();
            case GLOBAL, WAR, STAFF, TOWN -> ChatCopy.channelTownsUnavailable();
          };
      case NOT_A_MEMBER ->
          switch (channel) {
            case TEAM -> ChatCopy.channelNotOnTeam();
            case DEAD -> ChatCopy.channelDeadOnly();
            case NATION -> ChatCopy.channelNotInNation();
            case GLOBAL, WAR, STAFF, TOWN -> ChatCopy.channelNotInTown();
          };
    };
  }

  static String describe(ProfileError error) {
    return switch (error) {
      case CANNOT_HIDE_FOCUSED -> ChatCopy.profileCannotHideFocused();
      case ALREADY_HIDDEN -> ChatCopy.profileAlreadyHidden();
      case NOT_HIDDEN -> ChatCopy.profileNotHidden();
      case CANNOT_IGNORE_SELF -> ChatCopy.profileCannotIgnoreSelf();
      case CANNOT_IGNORE_STAFF -> ChatCopy.profileCannotIgnoreStaff();
      case ALREADY_IGNORED -> ChatCopy.profileAlreadyIgnored();
      case NOT_IGNORED -> ChatCopy.profileNotIgnored();
    };
  }
}
