package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.friends.app.FriendBook;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;

/** House-style friend messages and their clickable answers. */
final class FriendText {

  private FriendText() {}

  static Component info(String text) {
    return HouseStyle.info(FriendsCopy.label(), Component.text(text));
  }

  static Component info(Component text) {
    return HouseStyle.info(FriendsCopy.label(), text);
  }

  static Component success(String text) {
    return HouseStyle.success(FriendsCopy.label(), Component.text(text));
  }

  static Component error(String text) {
    return HouseStyle.error(FriendsCopy.label(), Component.text(text));
  }

  static void info(CommandSender to, String text) {
    to.sendMessage(info(text));
  }

  static void success(CommandSender to, String text) {
    to.sendMessage(success(text));
  }

  static void error(CommandSender to, String text) {
    to.sendMessage(error(text));
  }

  /** The name to show for {@code player}: the one they were last seen with. */
  static String name(FriendBook book, UUID player) {
    return book.knownName(player).orElseGet(player::toString);
  }

  /** "{player} wants to be friends. [Accept] [Deny]" */
  static Component request(String sender) {
    return info(Component.text(FriendsCopy.requestReceived(sender)).append(answers(sender)));
  }

  /** "[Accept] [Deny]" for {@code sender}'s request. */
  static Component answers(String sender) {
    return button(
            FriendsCopy.buttonAccept(),
            FriendsCopy.buttonAcceptHover(sender),
            "/friend accept " + sender,
            NamedTextColor.GREEN)
        .append(Component.text(" "))
        .append(
            button(
                FriendsCopy.buttonDeny(),
                FriendsCopy.buttonDenyHover(sender),
                "/friend deny " + sender,
                NamedTextColor.RED));
  }

  /** "[Cancel]" for the request the viewer sent {@code recipient}. */
  static Component withdraw(String recipient) {
    return button(
        FriendsCopy.buttonWithdraw(),
        FriendsCopy.buttonWithdrawHover(recipient),
        "/friend remove " + recipient,
        NamedTextColor.GRAY);
  }

  static String describe(FriendProblem problem, String player) {
    return switch (problem) {
      case FriendProblem.Self() -> FriendsCopy.errorSelf();
      case FriendProblem.AlreadyFriends() -> FriendsCopy.errorAlreadyFriends(player);
      case FriendProblem.AlreadyRequested() -> FriendsCopy.errorAlreadyRequested(player);
      case FriendProblem.NoRequest() -> FriendsCopy.errorNoRequest(player);
      case FriendProblem.NotFriends() -> FriendsCopy.errorNotFriends(player);
      case FriendProblem.FriendLimit(var max) -> FriendsCopy.errorFriendLimit(max);
      case FriendProblem.TheirFriendLimit(var max) ->
          FriendsCopy.errorTheirFriendLimit(player, max);
      case FriendProblem.PendingLimit(var max) -> FriendsCopy.errorPendingLimit(max);
      case FriendProblem.TheirPendingLimit() -> FriendsCopy.errorTheirPendingLimit(player);
      case FriendProblem.Busy() -> FriendsCopy.errorBusy();
      case FriendProblem.Stale() -> FriendsCopy.errorStale();
      case FriendProblem.SenderReview() -> FriendsCopy.errorSenderReview(player);
      case FriendProblem.Unavailable() -> FriendsCopy.errorUnavailable();
    };
  }

  private static Component button(
      String label, String hover, String command, NamedTextColor color) {
    return Component.text(label, color)
        .hoverEvent(HoverEvent.showText(Component.text(hover)))
        .clickEvent(ClickEvent.runCommand(command));
  }
}
