package com.shepherdjerred.thestorm.economy.app;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class EarningTipsTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  private final AtomicReference<Instant> now = new AtomicReference<>(Instant.EPOCH);
  private final EarningTips tips = new EarningTips(now::get);
  private final List<Component> heard = new ArrayList<>();
  private final Audience audience =
      new Audience() {
        @Override
        public void sendMessage(Component message) {
          heard.add(message);
        }
      };

  @Test
  void aPlayerHearsTheTipOnceInEachCooldown() {
    tips.offer(audience, ALICE);
    now.set(Instant.EPOCH.plus(EarningTips.COOLDOWN).minus(Duration.ofSeconds(1)));
    tips.offer(audience, ALICE);
    assertThat(heard).hasSize(1);

    tips.offer(audience, BOB);
    assertThat(heard).hasSize(2);

    now.set(Instant.EPOCH.plus(EarningTips.COOLDOWN));
    tips.offer(audience, ALICE);
    assertThat(heard).hasSize(3);
  }

  @Test
  void theTipOffersTheQuestJournalAndTheGuide() {
    tips.offer(audience, ALICE);

    var tip = heard.getFirst();
    assertThat(PlainTextComponentSerializer.plainText().serialize(tip))
        .isEqualTo(
            "[Wallet]: Earn crystals from Anna's daily reward, quests, and selling to Spawn"
                + " shopkeepers (/spawn is free once a day, and leaving Spawn is free): /quests"
                + " · How to earn");
    assertThat(clicks(tip))
        .containsExactly(
            ClickEvent.runCommand("/quests"),
            ClickEvent.openUrl("https://docs.ts-mc.net/trading/crystals/"));
  }

  private static List<ClickEvent<?>> clicks(Component component) {
    var found = new ArrayList<ClickEvent<?>>();
    var click = component.clickEvent();
    if (click != null) {
      found.add(click);
    }
    component.children().forEach(child -> found.addAll(clicks(child)));
    return found;
  }
}
