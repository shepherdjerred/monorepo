package com.shepherdjerred.thestorm.seasonal;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.status.ActiveSeasons;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.SeasonalEvent;
import com.shepherdjerred.thestorm.seasonal.adapter.db.JooqSeasonalStore;
import com.shepherdjerred.thestorm.seasonal.adapter.paper.SeasonalPaper;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.seasonal.config.SeasonalYaml;
import com.shepherdjerred.thestorm.seasonal.config.WorldOverlayFiles;
import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;
import org.jspecify.annotations.Nullable;

/**
 * Annual events in the main world: doors, collectible hunts, community goals, contests and themed
 * drops, with their progress and reward claims in SQLite. The {@code
 * the-storm-seasonal-events-enabled} flag is a kill switch; other modules read the running events
 * through {@link SeasonalCalendar}. When the discord module is on, the start post names the events
 * running.
 */
public final class SeasonalModule implements StormModule {

  private static final DateTimeFormatter UNTIL =
      DateTimeFormatter.ofPattern("MMM d", Locale.ENGLISH);

  private @Nullable SeasonalPaper paper;
  private @Nullable SeasonalIntegrations integrations;

  @Override
  public String id() {
    return "seasonal";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = SeasonalYaml.load(context.dataDirectory().resolve("seasonal.yml"));
    var world = context.plugin().getServer().getWorld(config.mainWorld());
    if (world == null) {
      throw new IllegalStateException("Seasonal main world is not loaded: " + config.mainWorld());
    }
    context.database().migrate(id(), SeasonalModule.class.getClassLoader());
    var store = new JooqSeasonalStore(context.database());
    context.services().require(PlayerResetRegistry.class).register(id(), store::reset);
    var layout = context.loadConfig("winter-vigil-fountain.json", FountainLayout.class);
    var protocol = context.loadConfig("fountain-reconcile.json", FountainProtocol.class);
    var overlays = WorldOverlayFiles.loadDirectory(context.dataDirectory().resolve("overlays"));
    var content = new SeasonalPaper.Content(config, layout, protocol, overlays);
    var started = SeasonalPaper.start(context, content, store);
    paper = started;
    var calendar = started.calendar();
    integrations = SeasonalIntegrations.start(context.services(), config, calendar);
    context.services().provide(SeasonalCalendar.class, calendar);
    context.services().provide(SeasonalStatsRead.class, started.statsRead());
    context
        .services()
        .provide(
            ActiveSeasons.class,
            () ->
                calendar.active(calendar.today()).stream()
                    .map(running -> running.event().title())
                    .toList());
    context
        .services()
        .find(DiscordRelay.class)
        .ifPresent(relay -> relay.addSeasonalEvents(() -> running(calendar)));
    context.logger().info("Loaded {} seasonal events", config.events().size());
  }

  @Override
  public void disable() {
    if (integrations != null) {
      integrations.stop();
      integrations = null;
    }
    if (paper != null) {
      paper.stop();
      paper = null;
    }
  }

  private static List<SeasonalEvent> running(SeasonalCalendar calendar) {
    return calendar.active(calendar.today()).stream()
        .map(running ->
            new SeasonalEvent(running.event().title(), UNTIL.format(running.occurrence().last())))
        .toList();
  }
}
