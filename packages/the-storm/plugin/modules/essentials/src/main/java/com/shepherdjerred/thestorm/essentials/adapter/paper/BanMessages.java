package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Ban;
import com.shepherdjerred.thestorm.essentials.domain.place.DurationText;
import java.time.Instant;
import net.kyori.adventure.text.Component;

/** The screens a kicked or banned player sees. */
final class BanMessages {

  private BanMessages() {}

  static Component kicked(String reason) {
    return MiniCopy.render(EssentialsCopy.richBanKicked(), MiniCopy.text("reason", reason));
  }

  static Component banned(Ban ban, Instant now) {
    var ends =
        ban.remaining(now)
            .map(left -> EssentialsCopy.banEndsIn(DurationText.format(left)))
            .orElseGet(EssentialsCopy::banEndsNever);
    return MiniCopy.render(
        EssentialsCopy.richBanBanned(),
        MiniCopy.text("reason", ban.reason()),
        MiniCopy.text("ends", ends));
  }
}
