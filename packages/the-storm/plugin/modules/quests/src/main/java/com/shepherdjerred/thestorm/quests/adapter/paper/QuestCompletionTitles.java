package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.quests.app.QuestService;
import com.shepherdjerred.thestorm.quests.domain.QuestsCopy;
import java.time.Duration;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.title.Title;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/** Titles for the same quest completions that the player sees in chat after saving. */
public final class QuestCompletionTitles {

  private static final String SETTING = "quests.completion_titles";
  private static final Title.Times TIMES =
      Title.Times.times(Duration.ofMillis(150), Duration.ofSeconds(2), Duration.ofMillis(350));

  private final ModuleContext context;
  private final ManagedGameplay gameplay;
  private final NamespacedKey key;

  private QuestCompletionTitles(ModuleContext context) {
    this.context = context;
    this.gameplay = context.services().require(ManagedGameplay.class);
    this.key = new NamespacedKey(context.plugin(), "quest_completion_titles");
  }

  public static void install(ModuleContext context, QuestService quests) {
    var titles = new QuestCompletionTitles(context);
    titles.bind();
    quests.onPresentedCompletion(titles::show);
  }

  private void show(UUID id, String quest) {
    var player = context.plugin().getServer().getPlayer(id);
    if (player == null || !enabled(player)) {
      return;
    }
    var _ =
        gameplay
            .clientSurfaces(id)
            .thenAcceptAsync(
                allowed -> {
                  if (allowed && player.isOnline() && enabled(player)) {
                    player.showTitle(
                        Title.title(
                            Component.text(QuestsCopy.completionTitle(), HouseStyle.BRAND),
                            Component.text(quest),
                            TIMES));
                  }
                },
                context.scheduler().mainThread())
            .exceptionally(failure -> {
              context.logger().error("Could not present the quest title for {}", id, failure);
              return null;
            });
  }

  private boolean enabled(Player player) {
    var value = player.getPersistentDataContainer().get(key, PersistentDataType.BYTE);
    if (value == null) {
      return true;
    }
    return switch (value.intValue()) {
      case 0 -> false;
      case 1 -> true;
      default ->
          throw new IllegalStateException("Invalid quest completion title preference: " + value);
    };
  }

  private void bind() {
    var server = context.plugin().getServer();
    var registry = context.services().require(SettingsRegistry.class);
    registry.requireDefault(SETTING, SettingValue.of(true));
    registry.bind(
        SETTING,
        SettingBinding.of(
            id -> {
              var player = server.getPlayer(id);
              return player == null
                  ? SettingBinding.unavailable(QuestsCopy.completionOnline())
                  : SettingBinding.available(SettingValue.of(enabled(player)));
            },
            (id, value) -> {
              var player = server.getPlayer(id);
              if (player == null) {
                return SettingBinding.refused(QuestsCopy.completionOnline());
              }
              player
                  .getPersistentDataContainer()
                  .set(
                      key, PersistentDataType.BYTE, SettingBinding.on(value) ? (byte) 1 : (byte) 0);
              return SettingBinding.saved(value);
            }));
  }
}
