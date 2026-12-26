package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.essentials.app.TeleportRefusal;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.place.DurationText;

/** Tells the payer why a teleport was refused and, when it cost too much, how to earn crystals. */
final class TeleportRefusals {

  private TeleportRefusals() {}

  static void tell(Ticket ticket, TeleportRefusal refusal, EarningTips tips) {
    var payer = ticket.payer();
    switch (refusal) {
      case TeleportRefusal.Cooldown(var cooldown) ->
          Say.error(
              payer,
              Say.TELEPORT,
              EssentialsCopy.teleportRefusedCooldown(DurationText.format(cooldown.remaining())));
      case TeleportRefusal.CannotAfford(var balance, var required) -> {
        Say.error(
            payer, Say.TELEPORT, EssentialsCopy.teleportRefusedCannotAfford(required, balance));
        tips.offer(payer, payer.getUniqueId());
      }
    }
  }
}
