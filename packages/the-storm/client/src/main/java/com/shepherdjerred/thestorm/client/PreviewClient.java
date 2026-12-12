package com.shepherdjerred.thestorm.client;

import java.io.IOException;
import java.nio.file.Path;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.resolver.ServerAddress;

/** Recording is available in ordinary clients; the dedicated launcher enables preview tools. */
public final class PreviewClient implements ClientModInitializer {
  public PreviewClient() {}

  @Override
  public void onInitializeClient() {
    var recording = new RecordedControls();
    recording.register();
    var file = System.getProperty("storm.client.session");
    if (file == null) {
      ClientTickEvents.END_CLIENT_TICK.register(client -> recording.tick(client, false));
      return;
    }
    var session = readSession(file);
    var actions = new ClientActions(session, recording);
    actions.startCaptures();
    var bridge = new LocalBridge(session, actions);
    ClientTickEvents.END_CLIENT_TICK.register(actions::tick);
    var connected = new boolean[] {false};
    ClientTickEvents.END_CLIENT_TICK.register(client -> {
      if (connected[0] || !(client.gui.screen() instanceof TitleScreen title)) return;
      connected[0] = true;
      var data = new ServerData("Storm Preview", session.server(), ServerData.Type.OTHER);
      ConnectScreen.startConnecting(
          title, client, ServerAddress.parseString(session.server()), data, false, null);
    });
    ClientLifecycleEvents.CLIENT_STARTED.register(client -> {
      client.options.pauseOnLostFocus = false;
      client.options.fov().set(70);
      client.options.framerateLimit().set(120);
      client.options.guiScale().set(4);
      DocsViewport.apply(client);
      client.resizeGui();
      client.options.inactivityFpsLimit().set(net.minecraft.client.InactivityFpsLimit.MINIMIZED);
      bridge.start(client);
    });
    ClientLifecycleEvents.CLIENT_STOPPING.register(client -> {
      actions.release(client);
      actions.closeCaptures(client);
      bridge.close();
    });
  }

  private static Session readSession(String file) {
    try {
      return Session.read(Path.of(file));
    } catch (IOException e) {
      throw new IllegalStateException("Cannot read preview session", e);
    }
  }
}
