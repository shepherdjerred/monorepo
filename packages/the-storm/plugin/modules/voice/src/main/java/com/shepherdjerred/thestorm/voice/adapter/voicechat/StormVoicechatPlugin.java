package com.shepherdjerred.thestorm.voice.adapter.voicechat;

import com.shepherdjerred.thestorm.voice.app.VoiceBridge;
import com.shepherdjerred.thestorm.voice.app.VoiceCoordinator;
import com.shepherdjerred.thestorm.voice.domain.VoiceGroupKind;
import de.maxhenkel.voicechat.api.BukkitVoicechatService;
import de.maxhenkel.voicechat.api.Group;
import de.maxhenkel.voicechat.api.VoicechatPlugin;
import de.maxhenkel.voicechat.api.VoicechatServerApi;
import de.maxhenkel.voicechat.api.events.CreateGroupEvent;
import de.maxhenkel.voicechat.api.events.EntitySoundPacketEvent;
import de.maxhenkel.voicechat.api.events.EventRegistration;
import de.maxhenkel.voicechat.api.events.JoinGroupEvent;
import de.maxhenkel.voicechat.api.events.LocationalSoundPacketEvent;
import de.maxhenkel.voicechat.api.events.MicrophonePacketEvent;
import de.maxhenkel.voicechat.api.events.PlayerConnectedEvent;
import de.maxhenkel.voicechat.api.events.PlayerDisconnectedEvent;
import de.maxhenkel.voicechat.api.events.SoundPacketEvent;
import de.maxhenkel.voicechat.api.events.StaticSoundPacketEvent;
import de.maxhenkel.voicechat.api.events.VoicechatServerStartedEvent;
import de.maxhenkel.voicechat.api.events.VoicechatServerStoppedEvent;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Server;
import org.jspecify.annotations.Nullable;

/**
 * Simple Voice Chat plugin bridge. The only class in the plugin permitted to import {@code
 * de.maxhenkel.voicechat.*}.
 */
public final class StormVoicechatPlugin implements VoicechatPlugin {

  private static final String PLUGIN_ID = "thestorm";

  private final VoiceCoordinator coordinator;
  private final AtomicReference<@Nullable VoicechatServerApi> serverApi;

  private StormVoicechatPlugin(
      VoiceCoordinator coordinator, AtomicReference<@Nullable VoicechatServerApi> serverApi) {
    this.coordinator = coordinator;
    this.serverApi = serverApi;
  }

  /**
   * Registers the Simple Voice Chat bridge if the {@code voicechat} plugin service is present.
   *
   * @return a supplier of the live active group count, or empty when Simple Voice Chat is absent
   */
  public static Optional<VoiceBridge> register(
      Server server, VoiceCoordinator coordinator, ComponentLogger logger) {
    var service = server.getServicesManager().load(BukkitVoicechatService.class);
    if (service == null) {
      logger.info("Simple Voice Chat plugin is not installed; voice integration stays idle");
      return Optional.empty();
    }
    var api = new AtomicReference<@Nullable VoicechatServerApi>();
    var plugin = new StormVoicechatPlugin(coordinator, api);
    service.registerPlugin(plugin);
    logger.info("Registered TheStorm Simple Voice Chat integration");
    return Optional.of(new Handle(api));
  }

  /** Live handle to query active group counts from the registered plugin. */
  private static final class Handle implements VoiceBridge {
    private final AtomicReference<@Nullable VoicechatServerApi> api;

    private Handle(AtomicReference<@Nullable VoicechatServerApi> api) {
      this.api = api;
    }

    @Override
    public int activeGroupCount() {
      var current = api.get();
      return current == null ? 0 : current.getGroups().size();
    }

    @Override
    public void close() {
      api.set(null);
    }
  }

  @Override
  public String getPluginId() {
    return PLUGIN_ID;
  }

  @Override
  public void registerEvents(EventRegistration registration) {
    registration.registerEvent(VoicechatServerStartedEvent.class, this::onServerStarted);
    registration.registerEvent(VoicechatServerStoppedEvent.class, this::onServerStopped);
    registration.registerEvent(PlayerConnectedEvent.class, this::onPlayerConnected);
    registration.registerEvent(PlayerDisconnectedEvent.class, this::onPlayerDisconnected);
    registration.registerEvent(CreateGroupEvent.class, this::onGroupCreated);
    registration.registerEvent(JoinGroupEvent.class, this::onGroupJoined);
    registration.registerEvent(MicrophonePacketEvent.class, this::onMicrophone);
    registration.registerEvent(EntitySoundPacketEvent.class, this::onSoundPacket);
    registration.registerEvent(LocationalSoundPacketEvent.class, this::onSoundPacket);
    registration.registerEvent(StaticSoundPacketEvent.class, this::onSoundPacket);
  }

  private void onServerStarted(VoicechatServerStartedEvent event) {
    serverApi.set(event.getVoicechat());
  }

  private void onServerStopped(VoicechatServerStoppedEvent event) {
    serverApi.set(null);
  }

  private void onPlayerConnected(PlayerConnectedEvent event) {
    var connection = event.getConnection();
    if (connection == null || connection.getPlayer() == null) {
      return;
    }
    coordinator.onConnected(connection.getPlayer().getUuid());
  }

  private void onPlayerDisconnected(PlayerDisconnectedEvent event) {
    coordinator.onDisconnected(event.getPlayerUuid());
  }

  private void onGroupCreated(CreateGroupEvent event) {
    var connection = event.getConnection();
    var group = event.getGroup();
    if (connection == null || connection.getPlayer() == null || group == null) {
      return;
    }
    coordinator.onGroupCreated(
        connection.getPlayer().getUuid(), groupKind(group.getType()), group.hasPassword());
  }

  private void onGroupJoined(JoinGroupEvent event) {
    var connection = event.getConnection();
    var group = event.getGroup();
    if (connection == null || connection.getPlayer() == null || group == null) {
      return;
    }
    coordinator.onGroupJoined(
        connection.getPlayer().getUuid(), groupKind(group.getType()), group.hasPassword());
  }

  private void onMicrophone(MicrophonePacketEvent event) {
    var sender = event.getSenderConnection();
    if (sender == null || sender.getPlayer() == null) {
      return;
    }
    var hasAudio = event.getPacket().getOpusEncodedData().length > 0;
    if (!coordinator.allowMicrophone(sender.getPlayer().getUuid(), hasAudio)) {
      event.cancel();
    }
  }

  private void onSoundPacket(SoundPacketEvent<?> event) {
    var sender = event.getSenderConnection();
    var receiver = event.getReceiverConnection();
    if (sender == null
        || sender.getPlayer() == null
        || receiver == null
        || receiver.getPlayer() == null) {
      return;
    }
    if (!coordinator.allowDelivery(sender.getPlayer().getUuid(), receiver.getPlayer().getUuid())) {
      event.cancel();
    }
  }

  private static VoiceGroupKind groupKind(Group.@Nullable Type type) {
    if (Group.Type.OPEN.equals(type)) {
      return VoiceGroupKind.OPEN;
    }
    if (Group.Type.ISOLATED.equals(type)) {
      return VoiceGroupKind.ISOLATED;
    }
    return VoiceGroupKind.NORMAL;
  }
}
