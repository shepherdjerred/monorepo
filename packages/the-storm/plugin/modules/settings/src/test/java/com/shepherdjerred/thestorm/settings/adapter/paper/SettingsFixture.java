package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsCatalogJson;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.plugin.PluginMock;

/** A settings registry with in-memory bindings and the menu and command over it. */
final class SettingsFixture implements AutoCloseable {

  static final String CATALOG =
      """
      {"version": 1,
       "categories": [
         {"id": "chat", "label": "Chat", "description": "Chat things.", "icon": "minecraft:writable_book"},
         {"id": "skills", "label": "Skills", "description": "Skill things.", "icon": "minecraft:experience_bottle"}
       ],
       "shortcuts": [{"module": "titles", "command": "title", "label": "Titles",
                      "description": "Choose a title.", "icon": "minecraft:name_tag"}],
       "settings": [
         {"key": "chat.messages", "module": "chat", "category": "chat", "type": "bool",
          "default": true, "label": "Messages", "description": "Get messages.", "web": true},
         {"key": "chat.spy", "module": "chat", "category": "chat", "type": "bool",
          "default": false, "label": "Spy", "description": "See messages.", "web": false,
          "permission": "thestorm.test.spy"},
         {"key": "chat.link", "module": "chat", "category": "chat", "type": "bool",
          "default": false, "label": "Discord", "description": "Discord messages.", "web": true},
         {"key": "skills.view", "module": "skills", "category": "skills", "type": "enum",
          "values": [{"id": "gui", "label": "Menu"}, {"id": "chat", "label": "Chat"}],
          "default": "gui", "label": "View", "description": "Which view opens.", "web": true}
       ]}
      """;

  final ServerMock server;
  final PluginMock plugin;
  final Map<String, SettingValue> values = new HashMap<>();
  final SettingsRegistry registry;
  final SettingsMenu menu;
  final SettingsCommand command;
  CompletableFuture<Void> persisted = CompletableFuture.completedFuture(null);

  SettingsFixture() {
    server = MockBukkit.mock();
    plugin = MockBukkit.createMockPlugin("TheStorm");
    server
        .getPluginManager()
        .addPermission(new Permission(SettingsCommand.PERMISSION, PermissionDefault.TRUE));
    registry = new SettingsRegistry(SettingsCatalogJson.parse(CATALOG), Runnable::run);
    for (var key : Set.of("chat.messages", "chat.spy", "skills.view")) {
      registry.bind(
          key,
          SettingBinding.of(
              player ->
                  SettingBinding.available(
                      values.getOrDefault(key, registry.definition(key).defaultValue())),
              (player, value) ->
                  persisted.thenApply(ignored -> {
                    values.put(key, value);
                    return Result.ok(value);
                  })));
    }
    registry.bind(
        "chat.link",
        SettingBinding.of(
            player -> SettingBinding.unavailable("Link your account first."),
            (UUID player, SettingValue value) ->
                java.util.concurrent.CompletableFuture.completedFuture(
                    Result.<SettingValue, String>err("Link your account first."))));
    registry.complete(Set.of("chat", "skills", "titles"));
    var settings = new PlayerSettings(registry, plugin.getComponentLogger());
    var scheduler = new PaperScheduler(plugin);
    menu =
        new SettingsMenu(
            settings,
            new Menus(plugin, scheduler),
            new Dialogs(server, scheduler, Duration.ofMinutes(1)));
    command = new SettingsCommand(settings, menu);
  }

  @Override
  public void close() {
    MockBukkit.unmock();
  }
}
