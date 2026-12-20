package com.shepherdjerred.thestorm.tracks.adapter.paper.ui;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.tracks.app.Quote;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.domain.Explanations;
import com.shepherdjerred.thestorm.tracks.domain.TracksConfig;
import com.shepherdjerred.thestorm.tracks.domain.TracksCopy;
import com.shepherdjerred.thestorm.tracks.domain.Wording;
import com.shepherdjerred.thestorm.tracks.domain.purchase.TrackStanding;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

/**
 * Builds the {@code /perks} menu's items from the configured tracks. Constructing it checks that
 * every track's {@code icon} in {@code tracks.yml} names an item, so a bad icon stops the module
 * from enabling.
 */
public final class PerkItems {

  /** Tooltip lines wrap at about this many characters. */
  static final int WRAP = 36;

  private static final String FULL = "■";
  private static final String EMPTY = "□";
  private static final Pattern SPACES = Pattern.compile(" ");

  private final TracksConfig config;
  private final Explanations explanations;
  private final InstantSource time;
  private final Map<Track, Material> icons;

  public PerkItems(TracksConfig config, Explanations explanations, InstantSource time) {
    this.config = config;
    this.explanations = explanations;
    this.time = time;
    this.icons = icons(config);
  }

  /** Each track's icon, failing on a name that is not an item. */
  static Map<Track, Material> icons(TracksConfig config) {
    var icons = new EnumMap<Track, Material>(Track.class);
    for (var track : Track.values()) {
      var name = config.info(track).icon();
      var material = Material.getMaterial(name);
      if (material == null || material.isAir() || !material.isItem()) {
        throw new IllegalArgumentException(
            "tracks.yml: " + track.id() + " icon " + name + " is not an item");
      }
      icons.put(track, material);
    }
    return icons;
  }

  Explanations explanations() {
    return explanations;
  }

  InstantSource time() {
    return time;
  }

  /** {@code track}'s name in its color. */
  Component name(Track track) {
    return plain(explanations.name(track), color(track));
  }

  /**
   * An overview card: level, primary marker, next price and the first reason it cannot be bought.
   */
  ItemStack card(TrackStanding standing) {
    var lore = about(standing);
    lore.addAll(nextLines(standing));
    lore.add(Component.empty());
    lore.add(plain(TracksCopy.menuCardClick(), NamedTextColor.YELLOW));
    return trackIcon(standing, lore);
  }

  /** The track view's header: the summary, level, primary marker and how to train next. */
  ItemStack header(TrackStanding standing) {
    var lore = about(standing);
    lore.add(Component.empty());
    if (standing.next().isEmpty()) {
      lore.add(plain(TracksCopy.menuMastered(), NamedTextColor.GOLD));
    } else if (standing.buyable()) {
      var quote = standing.next().get();
      lore.addAll(
          wrap(
              TracksCopy.menuHeaderTrain(explanations.ranked(standing.track(), quote.level())),
              NamedTextColor.GREEN));
    } else {
      lore.addAll(
          wrap(
              explanations.explain(standing.problems().getFirst(), time.instant()),
              NamedTextColor.RED));
    }
    return trackIcon(standing, lore);
  }

  private List<Component> about(TrackStanding standing) {
    var track = standing.track();
    var lore = new ArrayList<Component>(wrap(config.info(track).summary(), NamedTextColor.GRAY));
    lore.add(Component.empty());
    lore.add(progress(track, standing.level()));
    if (standing.primary()) {
      lore.add(plain(TracksCopy.menuPrimaryBadge(), NamedTextColor.GOLD));
    }
    return lore;
  }

  private ItemStack trackIcon(TrackStanding standing, List<Component> lore) {
    var track = standing.track();
    return item(icon(track), name(track).decorate(TextDecoration.BOLD), lore, standing.primary());
  }

  private Material icon(Track track) {
    return requireNonNull(icons.get(track), track::id);
  }

  /** Level {@code level} of the standing's track: unlocked green, next yellow, otherwise grey. */
  ItemStack levelPane(TrackStanding standing, int level) {
    var track = standing.track();
    var info = config.info(track).level(level);
    var owned = level <= standing.level();
    var next = level == standing.level() + 1;
    var color = owned ? NamedTextColor.GREEN : next ? NamedTextColor.YELLOW : NamedTextColor.GRAY;
    var material =
        owned
            ? Material.LIME_STAINED_GLASS_PANE
            : next ? Material.YELLOW_STAINED_GLASS_PANE : Material.GRAY_STAINED_GLASS_PANE;
    var lore = new ArrayList<Component>();
    for (var unlock : info.unlocks()) {
      lore.addAll(wrap(TracksCopy.menuLevelUnlockBullet(unlock), NamedTextColor.GRAY));
    }
    lore.add(Component.empty());
    if (owned) {
      lore.add(plain(TracksCopy.menuLevelUnlocked(), NamedTextColor.GREEN));
    } else if (next) {
      standing
          .next()
          .ifPresent(quote ->
              lore.add(
                  plain(
                      TracksCopy.menuLevelNext(explanations.crystals(quote.cost())),
                      NamedTextColor.YELLOW)));
      lore.add(plain(TracksCopy.menuLevelClickTrain(), NamedTextColor.YELLOW));
    } else {
      lore.add(
          plain(
              TracksCopy.menuLevelTrainFirst(Wording.numeral(level - 1)),
              NamedTextColor.DARK_GRAY));
    }
    return item(
        material,
        plain(Wording.numeral(level) + " · " + info.title(), color).decorate(TextDecoration.BOLD),
        lore,
        false);
  }

  /** Buys the next level, or says why it cannot be bought, or that the track is mastered. */
  ItemStack buyButton(TrackStanding standing, long crystals) {
    var track = standing.track();
    if (standing.next().isEmpty()) {
      return item(
          Material.NETHER_STAR,
          plain(TracksCopy.menuMastered(), NamedTextColor.GOLD).decorate(TextDecoration.BOLD),
          wrap(
              TracksCopy.menuBuyHighest(explanations.ranked(track, Track.MAX_LEVEL)),
              NamedTextColor.GRAY),
          true);
    }
    var quote = standing.next().get();
    var lore = new ArrayList<Component>();
    lore.add(
        plain(TracksCopy.menuPrice(explanations.crystals(quote.cost())), NamedTextColor.WHITE));
    lore.add(
        plain(TracksCopy.menuBalanceHave(explanations.crystals(crystals)), NamedTextColor.GRAY));
    lore.add(Component.empty());
    if (standing.buyable()) {
      lore.add(plain(TracksCopy.menuBuyConfirmHint(), NamedTextColor.GREEN));
      return item(
          Material.EMERALD,
          plain(
                  TracksCopy.menuBuyTrain(explanations.ranked(track, quote.level())),
                  NamedTextColor.GREEN)
              .decorate(TextDecoration.BOLD),
          lore,
          true);
    }
    var now = time.instant();
    for (var problem : standing.problems()) {
      lore.addAll(wrap(explanations.explain(problem, now), NamedTextColor.RED));
    }
    return item(
        Material.BARRIER,
        plain(
                TracksCopy.menuBuyBlocked(explanations.ranked(track, quote.level())),
                NamedTextColor.RED)
            .decorate(TextDecoration.BOLD),
        lore,
        false);
  }

  /** The confirmation's centrepiece: what is being bought, for how much, and what it commits to. */
  ItemStack offer(Quote quote, boolean becomesPrimary) {
    var lore = new ArrayList<Component>();
    lore.add(
        plain(TracksCopy.menuPrice(explanations.crystals(quote.cost())), NamedTextColor.WHITE));
    for (var unlock : config.info(quote.track()).level(quote.level()).unlocks()) {
      lore.addAll(wrap(TracksCopy.menuLevelUnlockBullet(unlock), NamedTextColor.GRAY));
    }
    if (becomesPrimary) {
      lore.add(Component.empty());
      lore.addAll(wrap(TracksCopy.menuOfferPrimary(), NamedTextColor.GOLD));
    }
    var cooldown = config.purchaseCooldown();
    if (!cooldown.isZero()) {
      lore.add(Component.empty());
      lore.addAll(
          wrap(TracksCopy.menuOfferCooldown(Wording.wait(cooldown)), NamedTextColor.DARK_GRAY));
    }
    return item(
        icon(quote.track()),
        plain(
                TracksCopy.menuConfirmTitle(explanations.ranked(quote.track(), quote.level())),
                color(quote.track()))
            .decorate(TextDecoration.BOLD),
        lore,
        true);
  }

  /** The player's crystals. */
  ItemStack balance(long crystals) {
    return item(
        Material.AMETHYST_SHARD,
        plain(
            TracksCopy.menuBalanceTitle(explanations.crystals(crystals)),
            NamedTextColor.LIGHT_PURPLE),
        wrap(TracksCopy.menuBalanceLore(), NamedTextColor.GRAY),
        false);
  }

  /** How tracks work, and the chat versions of the menu. */
  ItemStack help() {
    var lore = new ArrayList<Component>();
    lore.addAll(wrap(TracksCopy.menuHelpLine1(), NamedTextColor.GRAY));
    lore.addAll(wrap(TracksCopy.menuHelpLine2(), NamedTextColor.GRAY));
    lore.add(Component.empty());
    lore.add(plain(TracksCopy.menuHelpTextHint(), NamedTextColor.DARK_GRAY));
    lore.add(plain(TracksCopy.menuHelpInfoHint(), NamedTextColor.DARK_GRAY));
    return item(Material.BOOK, plain(TracksCopy.menuHelpTitle(), NamedTextColor.AQUA), lore, false);
  }

  ItemStack back() {
    return item(
        Material.ARROW,
        plain(TracksCopy.menuBackTitle(), NamedTextColor.YELLOW),
        List.of(plain(TracksCopy.menuBackLore(), NamedTextColor.GRAY)),
        false);
  }

  ItemStack close() {
    return item(
        Material.BARRIER, plain(TracksCopy.menuClose(), NamedTextColor.RED), List.of(), false);
  }

  ItemStack confirm() {
    return item(
        Material.LIME_WOOL,
        plain(TracksCopy.menuConfirmButton(), NamedTextColor.DARK_GREEN)
            .decorate(TextDecoration.BOLD),
        List.of(),
        false);
  }

  ItemStack cancel() {
    return item(
        Material.RED_WOOL,
        plain(TracksCopy.menuCancelButton(), NamedTextColor.DARK_RED).decorate(TextDecoration.BOLD),
        List.of(),
        false);
  }

  /** Stands in for CONFIRM while the purchase runs. */
  ItemStack working() {
    return item(
        Material.CLOCK, plain(TracksCopy.menuWorking(), NamedTextColor.GRAY), List.of(), false);
  }

  ItemStack filler() {
    return item(Material.BLACK_STAINED_GLASS_PANE, Component.text(" "), List.of(), false);
  }

  private TextColor color(Track track) {
    return TextColor.color(config.info(track).rgb());
  }

  /** Five boxes, filled up to {@code level} in the track's color, then the numeral. */
  private Component progress(Track track, int level) {
    var label =
        level == 0
            ? TracksCopy.menuProgressUntrained()
            : TracksCopy.menuProgressLevel(
                Wording.numeral(level), Wording.numeral(Track.MAX_LEVEL));
    return Component.text()
        .append(Component.text(FULL.repeat(level), color(track)))
        .append(Component.text(EMPTY.repeat(Track.MAX_LEVEL - level), NamedTextColor.DARK_GRAY))
        .append(Component.text("  " + label, NamedTextColor.WHITE))
        .build()
        .decoration(TextDecoration.ITALIC, false);
  }

  private List<Component> nextLines(TrackStanding standing) {
    if (standing.next().isEmpty()) {
      return List.of(plain(TracksCopy.menuMastered(), NamedTextColor.GOLD));
    }
    var quote = standing.next().get();
    var lines = new ArrayList<Component>();
    lines.add(
        plain(
            TracksCopy.menuCardNext(
                Wording.numeral(quote.level()), explanations.crystals(quote.cost())),
            NamedTextColor.AQUA));
    if (standing.problems().isEmpty()) {
      lines.add(plain(TracksCopy.menuCardReady(), NamedTextColor.GREEN));
    } else {
      lines.addAll(
          wrap(
              explanations.explain(standing.problems().getFirst(), time.instant()),
              NamedTextColor.RED));
    }
    return lines;
  }

  private static ItemStack item(
      Material material, Component name, List<Component> lore, boolean glint) {
    var stack = ItemStack.of(material);
    stack.editMeta(meta -> {
      meta.displayName(name.decoration(TextDecoration.ITALIC, false));
      meta.lore(lore.stream().map(line -> line.decoration(TextDecoration.ITALIC, false)).toList());
      if (glint) {
        meta.setEnchantmentGlintOverride(true);
      }
    });
    return stack;
  }

  private static Component plain(String text, TextColor color) {
    return Component.text(text, color).decoration(TextDecoration.ITALIC, false);
  }

  /** {@code text} broken at spaces into lines of about {@link #WRAP} characters. */
  static List<Component> wrap(String text, TextColor color) {
    var lines = new ArrayList<Component>();
    var line = new StringBuilder();
    for (var word : SPACES.splitAsStream(text).toList()) {
      if (!line.isEmpty() && line.length() + 1 + word.length() > WRAP) {
        lines.add(plain(line.toString(), color));
        line.setLength(0);
      }
      if (!line.isEmpty()) {
        line.append(' ');
      }
      line.append(word);
    }
    if (!line.isEmpty()) {
      lines.add(plain(line.toString(), color));
    }
    return lines;
  }
}
