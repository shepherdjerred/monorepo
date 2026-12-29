package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Recap;
import com.shepherdjerred.thestorm.settings.app.News;
import com.shepherdjerred.thestorm.settings.app.News.Section;
import com.shepherdjerred.thestorm.settings.app.NewsStore;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

record NewsPublisher(ModuleContext context, NewsStore store) implements Recap {
  @Override
  public void friendship(UUID actor, UUID other, boolean request) {
    publish(
        List.of(
            new News(
                0,
                new News.Audience(other, Optional.empty(), false),
                new News.Delivery(Section.FRIENDS, true, false, request),
                new News.Message(
                    actor,
                    request ? SettingsCopy.recapRequest() : SettingsCopy.recapAccepted(),
                    context.time().instant()))));
  }

  @Override
  public void lock(LockUpdate update) {
    var owner = update.owner();
    var player = update.player();
    var action = update.action();
    var count = update.batch().count();
    var until = update.batch().until();
    var text =
        switch (action) {
          case "open" -> SettingsCopy.recapOpen();
          case "move" -> SettingsCopy.recapMove();
          case "admin" -> SettingsCopy.recapAdmin();
          case "remove" -> SettingsCopy.recapRemove();
          default -> throw new IllegalArgumentException("Unknown lock action " + action);
        };
    var removed = "remove".equals(action);
    var detail = expires(SettingsCopy.recapLocked(count, text), until);
    publish(
        List.of(
            new News(
                0,
                new News.Audience(player, Optional.empty(), false),
                new News.Delivery(Section.ACCESS, true, removed, false),
                new News.Message(owner, detail, context.time().instant()))));
  }

  @Override
  public void town(TownUpdate update) {
    var news = new ArrayList<News>();
    var now = context.time().instant();
    var detail =
        update
            .nation()
            .map(group ->
                group.invitation()
                    ? SettingsCopy.recapNationInvite(group.name())
                    : SettingsCopy.recapNationJoined(group.townName(), group.name()))
            .orElseGet(
                () -> expires(describe(update.change().action()), update.change().expires()));
    boolean nation = "NATION".equals(update.change().action());
    boolean loss =
        "REVOKED".equals(update.change().action()) || "EMERGENCY".equals(update.change().action());
    if (!nation && !update.change().target().equals(update.change().actor())) {
      news.add(
          new News(
              0,
              new News.Audience(update.change().target(), Optional.empty(), false),
              new News.Delivery(Section.ACCESS, true, loss, false),
              new News.Message(update.change().actor(), detail, now)));
    }
    var leaders = !nation || update.nation().filter(Recap.Nation::invitation).isPresent();
    var groupId = update.nation().map(Recap.Nation::id);
    var audience = context.services().require(Recap.Audience.class);
    for (var player : update.audience()) {
      if (player.equals(update.change().actor()) || player.equals(update.change().target()))
        continue;
      if (!audience.eligible(player, update.town(), leaders, groupId)) continue;
      news.add(
          new News(
              0,
              new News.Audience(player, Optional.of(update.town()), leaders),
              new News.Delivery(Section.TOWNS, leaders || groupId.isPresent(), false, false),
              new News.Message(update.change().actor(), detail, now, groupId)));
    }
    if (!news.isEmpty()) publish(news);
  }

  private static String describe(String action) {
    return switch (action) {
      case "HOME" -> SettingsCopy.recapHome();
      case "TRUST" -> SettingsCopy.recapTrust();
      case "VISITOR" -> SettingsCopy.recapVisitor();
      case "BUILDER" -> SettingsCopy.recapBuilder();
      case "REVOKED" -> SettingsCopy.recapRevoked();
      case "EMERGENCY" -> SettingsCopy.recapEmergency();
      case "NATION" -> SettingsCopy.recapNation();
      case "TOWN_RULES" -> SettingsCopy.recapRules();
      case "HOME_ZONE" -> SettingsCopy.recapZone();
      case "OUTPOST" -> SettingsCopy.recapOutpost();
      default -> throw new IllegalArgumentException("Unknown town action " + action);
    };
  }

  private static String expires(String detail, Optional<Instant> until) {
    return until.map(time -> SettingsCopy.recapUntil(detail, time.toString())).orElse(detail);
  }

  CompletableFuture<Void> highlight(UUID staff, String text) {
    return store.publish(
        List.of(
            new News(
                0,
                new News.Audience(News.EVERYONE, Optional.empty(), false),
                new News.Delivery(Section.SERVER, true, false, false),
                new News.Message(staff, text, context.time().instant()))));
  }

  private void publish(List<News> items) {
    var _ =
        store
            .publish(items)
            .whenCompleteAsync(
                (saved, error) -> {
                  if (error != null)
                    context.logger().error("Could not persist recap entries", error);
                },
                context.scheduler().mainThread());
  }
}
