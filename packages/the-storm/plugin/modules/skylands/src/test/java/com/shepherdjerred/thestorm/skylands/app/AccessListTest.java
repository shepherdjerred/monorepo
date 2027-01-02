package com.shepherdjerred.thestorm.skylands.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsAccess;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.Test;

final class AccessListTest {
  private static final WorldEntry.Visitor TESTER =
      new WorldEntry.Visitor(UUID.randomUUID(), "tester");
  private static final WorldEntry.Visitor STRANGER =
      new WorldEntry.Visitor(UUID.randomUUID(), "Stranger");

  private final BossKills kills = NoKills.loaded();
  private final AccessList list = new AccessList(kills);

  private void credit(WorldEntry.Visitor visitor, EntryBoss boss) {
    var _ = kills.credit(visitor.id(), boss);
  }

  private static WorldEntry.Refusal settled(String message) {
    return new WorldEntry.Refusal(Component.text(message), true);
  }

  @Test
  void refusesEveryoneButSettlesNothingBeforeTheFirstRead() {
    assertThat(list.refusal(TESTER))
        .hasValueSatisfying(refusal -> assertThat(refusal.settled()).isFalse());
  }

  @Test
  void admitsListedPlayersInAnyLetterCaseWithoutAnyKill() {
    list.update(new SkylandsAccess(false, List.of("Tester")));
    assertThat(list.refusal(TESTER)).isEmpty();
    assertThat(list.refusal(STRANGER)).contains(settled(SkylandsCopy.entryRebuilding()));
  }

  @Test
  void killsDoNotAdmitAnyoneBeforeTheWorldOpens() {
    credit(STRANGER, EntryBoss.WITHER);
    credit(STRANGER, EntryBoss.ENDER_DRAGON);
    list.update(new SkylandsAccess(false, List.of("Tester")));
    assertThat(list.refusal(STRANGER)).contains(settled(SkylandsCopy.entryRebuilding()));
  }

  @Test
  void refusesAPlayerTakenOffTheList() {
    list.update(new SkylandsAccess(false, List.of("Tester")));
    list.update(new SkylandsAccess(false, List.of()));
    assertThat(list.refusal(TESTER)).isPresent();
  }

  @Test
  void onceOpenItTakesBothBossesAndSaysWhichIsLeft() {
    list.update(new SkylandsAccess(true, List.of()));
    assertThat(list.refusal(STRANGER)).contains(settled(SkylandsCopy.entryNeedsBoth()));
    credit(STRANGER, EntryBoss.WITHER);
    assertThat(list.refusal(STRANGER)).contains(settled(SkylandsCopy.entryNeedsDragon()));
    credit(TESTER, EntryBoss.ENDER_DRAGON);
    assertThat(list.refusal(TESTER)).contains(settled(SkylandsCopy.entryNeedsWither()));
    credit(STRANGER, EntryBoss.ENDER_DRAGON);
    assertThat(list.refusal(STRANGER)).isEmpty();
  }

  @Test
  void onceOpenTheListAdmitsNobody() {
    list.update(new SkylandsAccess(true, List.of("Tester")));
    assertThat(list.refusal(TESTER)).contains(settled(SkylandsCopy.entryNeedsBoth()));
  }

  @Test
  void onceOpenNobodyInsideIsMovedWhileTheKillsAreUnread() {
    var early = new AccessList(NoKills.unread());
    early.update(new SkylandsAccess(true, List.of()));
    assertThat(early.refusal(TESTER))
        .contains(new WorldEntry.Refusal(Component.text(SkylandsCopy.entryChecking()), false));
  }

  @Test
  void rejectsABlankName() {
    assertThatThrownBy(() -> new SkylandsAccess(false, List.of(" ")))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
