package com.shepherdjerred.thestorm.client;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.inventory.InventoryScreen;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.item.component.SwingAnimation;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import tools.jackson.databind.JsonNode;

/** All state access and ordinary game actions happen on Minecraft's client thread. */
final class ClientActions {
  private final Session session;
  private final InputLease inputs = new InputLease();
  private final CameraPan pan = new CameraPan();
  private final Captures captures;
  private final VideoCapture videos;
  private final DuelCapture duels;
  private final FramePacing pacing;
  private final DocsCapture docs;
  private final ClientObservations observations = new ClientObservations();
  private final RecordedControls recording;
  private int automationTicks;

  ClientActions(Session session, RecordedControls recording) {
    this.session = session;
    this.recording = recording;
    captures = new Captures(session.artifacts());
    videos = new VideoCapture(session.artifacts());
    duels = new DuelCapture(session.artifacts(), videos::marker);
    pacing = new FramePacing(session.artifacts());
    docs = new DocsCapture(session.artifacts());
    net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents.GAME.register(
        observations::message);
  }

  CompletableFuture<Object> submit(Minecraft client, UUID peer, Protocol.Request request) {
    var args = request.arguments();
    if (session.live()
        && !Set.of("status", "shutdown", "release", "capture", "look", "hotbar", "input")
            .contains(request.action())) {
      throw new IllegalArgumentException("Action is not available in a live session");
    }
    if (Set.of("messages", "screen-inspect", "screen-activate", "screen-type")
        .contains(request.action())) return observe(client, request);
    if (request.action().startsWith("record-")) return record(client, request);
    if (Set.of("status", "shutdown", "release", "release-inputs", "server-list", "respawn")
        .contains(request.action())) {
      return control(client, request);
    }
    if (request.action().startsWith("frame-pacing-")) return framePacing(client, request);
    if (request.action().startsWith("video-")) return video(client, request);
    if (request.action().startsWith("duel-")) return duel(client, request);
    if (videos.active()) throw new IllegalStateException("Rendered capture owns the camera");
    if (request.action().equals("capture")) return captures.capture(client, args);
    if (request.action().equals("sign-write")) return writeSign(client, args);
    requireWorld(client);
    if (request.action().equals("pan")) return pan.start(client, peer, args);
    if (request.action().equals("input")) return input(client, peer, args);
    return CompletableFuture.completedFuture(ordinary(client, request));
  }

  private CompletableFuture<Object> observe(Minecraft client, Protocol.Request request) {
    var result =
        switch (request.action()) {
          case "messages" -> observations.messages(request.arguments());
          case "screen-inspect" -> {
            Protocol.keys(request.arguments(), Set.of());
            yield observations.screen(client);
          }
          case "screen-activate" -> {
            if (videos.active())
              throw new IllegalStateException("Rendered capture owns the camera");
            yield observations.activate(client, request.arguments());
          }
          case "screen-type" -> {
            if (videos.active())
              throw new IllegalStateException("Rendered capture owns the camera");
            yield observations.type(client, request.arguments());
          }
          default -> throw new IllegalArgumentException("Unknown observation action");
        };
    return CompletableFuture.completedFuture(result);
  }

  private CompletableFuture<Object> record(Minecraft client, Protocol.Request request) {
    if (videos.active() || pacing.active())
      throw new IllegalStateException("Another capture is active");
    if (request.action().equals("record-arm")) return docs.arm(client, request.arguments());
    if (request.action().equals("record-marker"))
      return CompletableFuture.completedFuture(docs.marker(request.arguments()));
    Protocol.keys(request.arguments(), Set.of());
    var result =
        switch (request.action()) {
          case "record-start" -> docs.start();
          case "record-status" -> docs.status();
          case "record-cancel" -> {
            docs.cancel(client);
            yield docs.status();
          }
          default -> throw new IllegalArgumentException("Unknown docs recorder action");
        };
    return CompletableFuture.completedFuture(result);
  }

  private CompletableFuture<Object> writeSign(Minecraft client, JsonNode args) {
    requireWorld(client);
    Protocol.keys(args, Set.of("lines"));
    var lines = args.required("lines");
    if (!lines.isArray() || lines.size() != 4) {
      throw new IllegalArgumentException("Sign text requires four lines");
    }
    for (var line : lines) {
      if (!line.isString() || line.stringValue().length() > 15) {
        throw new IllegalArgumentException("Invalid sign line");
      }
    }
    if (!(client.gui.screen()
        instanceof net.minecraft.client.gui.screens.inventory.AbstractSignEditScreen screen)) {
      throw new IllegalStateException("Open a sign editor first");
    }
    for (var line : lines) {
      line.stringValue()
          .codePoints()
          .forEach(code -> screen.charTyped(new net.minecraft.client.input.CharacterEvent(code)));
      // Minecraft 26.3 uses SDL keycodes; 81 is the down arrow.
      screen.keyPressed(new net.minecraft.client.input.KeyEvent(81, 0, 0));
    }
    screen.onClose();
    return CompletableFuture.completedFuture("Sign submitted");
  }

  private CompletableFuture<Object> control(Minecraft client, Protocol.Request request) {
    var args = request.arguments();
    if (request.action().equals("release-inputs")) {
      Protocol.keys(args, Set.of());
      inputs.release();
      apply(client);
      return CompletableFuture.completedFuture("Inputs released");
    }
    if (request.action().equals("respawn")) {
      requireWorld(client);
      Protocol.keys(args, Set.of());
      if (!(client.gui.screen() instanceof net.minecraft.client.gui.screens.DeathScreen)
          || client.player == null) {
        throw new IllegalStateException("Respawn requires the death screen");
      }
      client.player.respawn();
      return CompletableFuture.completedFuture("Respawn requested");
    }
    if (request.action().equals("status")) {
      Protocol.keys(args, Set.of());
      var state = Protocol.JSON.valueToTree(ClientSnapshot.read(client));
      var object = (tools.jackson.databind.node.ObjectNode) state;
      object.set("heldInputs", Protocol.JSON.valueToTree(inputs.buttons()));
      object.put("pid", ProcessHandle.current().pid());
      return CompletableFuture.completedFuture(object);
    }
    if (request.action().equals("shutdown")) {
      Protocol.keys(args, Set.of());
      release(client);
      client.stop();
      return CompletableFuture.completedFuture("Client stopping");
    }
    if (request.action().equals("release")) {
      Protocol.keys(args, Set.of());
      release(client);
      return CompletableFuture.completedFuture("Inputs released");
    }
    if (request.action().equals("server-list")) {
      Protocol.keys(args, Set.of());
      if (videos.active()) throw new IllegalStateException("Rendered capture owns the camera");
      release(client);
      var servers = new net.minecraft.client.multiplayer.ServerList(client);
      servers.load();
      servers.add(
          new net.minecraft.client.multiplayer.ServerData(
              "The Storm",
              session.server(),
              net.minecraft.client.multiplayer.ServerData.Type.OTHER),
          false);
      servers.save();
      client.disconnectWithSavingScreen();
      client.setScreenAndShow(
          new net.minecraft.client.gui.screens.multiplayer.JoinMultiplayerScreen(
              new net.minecraft.client.gui.screens.TitleScreen()));
      return CompletableFuture.completedFuture("Multiplayer server list opened");
    }
    throw new IllegalArgumentException("Unknown control action: " + request.action());
  }

  private Object ordinary(Minecraft client, Protocol.Request request) {
    var args = request.arguments();
    automationTicks = 2;
    return switch (request.action()) {
      case "look" -> look(client, args);
      case "hotbar" -> hotbar(client, args);
      case "inventory" -> inventory(client, args);
      case "chat-open", "advancements" -> ClientScreens.open(client, request.action(), args);
      case "hover-slot" -> ClientScreens.hover(client, args);
      case "gui-scale" -> ClientScreens.scale(client, args);
      case "frame-cap" -> {
        if (docs.active())
          throw new IllegalStateException("Cannot change frame cap during capture");
        yield ClientScreens.frameCap(client, args);
      }
      case "close" -> close(client, args);
      case "click" -> click(client, args);
      case "command" -> command(client, args);
      case "clear-overlays" -> {
        Protocol.keys(args, Set.of());
        client.gui.hud.getChat().clearMessages(false);
        client.gui.toastManager().clear();
        yield "Transient overlays cleared";
      }
      case "attack", "use" -> interact(client, request);
      default -> throw new IllegalArgumentException("Unknown action: " + request.action());
    };
  }

  private CompletableFuture<Object> video(Minecraft client, Protocol.Request request) {
    if (docs.active()) throw new IllegalStateException("Docs capture is active");
    var args = request.arguments();
    if (request.action().equals("video-arm") || request.action().equals("video-duel-arm")) {
      if (pacing.active()) throw new IllegalStateException("Frame pacing measurement is active");
      requireWorld(client);
      if (inputs.active()) throw new IllegalStateException("Release inputs before recording");
      return videos.arm(client, args, request.action().equals("video-duel-arm"));
    }
    Protocol.keys(args, Set.of());
    var result =
        switch (request.action()) {
          case "video-ready" -> {
            requireWorld(client);
            yield VideoCapture.cameraReady(client);
          }
          case "video-status" -> videos.status();
          case "video-cancel" -> {
            videos.cancel(client);
            yield videos.status();
          }
          case "video-start" -> {
            requireWorld(client);
            yield videos.start();
          }
          default ->
              throw new IllegalArgumentException("Unknown video action: " + request.action());
        };
    return CompletableFuture.completedFuture(result);
  }

  private CompletableFuture<Object> framePacing(Minecraft client, Protocol.Request request) {
    if (request.action().equals("frame-pacing-start")) {
      requireWorld(client);
      if (videos.active() || docs.active())
        throw new IllegalStateException("Video capture is active");
      return CompletableFuture.completedFuture(pacing.start(client, request.arguments()));
    }
    Protocol.keys(request.arguments(), Set.of());
    if (!request.action().equals("frame-pacing-status"))
      throw new IllegalArgumentException("Unknown frame pacing action: " + request.action());
    return CompletableFuture.completedFuture(pacing.status());
  }

  private CompletableFuture<Object> duel(Minecraft client, Protocol.Request request) {
    var args = request.arguments();
    if (request.action().equals("duel-arm")) {
      requireWorld(client);
      if (!java.util.Objects.requireNonNull(client.player).isSpectator())
        throw new IllegalStateException("Native duel clock requires a spectator observer");
      return CompletableFuture.completedFuture(duels.arm(args));
    }
    Protocol.keys(args, Set.of());
    return switch (request.action()) {
      case "duel-status" -> CompletableFuture.completedFuture(duels.status());
      case "duel-seal" -> duels.seal();
      case "duel-cancel" -> {
        duels.cancel();
        yield CompletableFuture.completedFuture(duels.status());
      }
      default -> throw new IllegalArgumentException("Unknown duel clock action");
    };
  }

  void tick(Minecraft client) {
    pan.tick(client);
    docs.tick(client);
    pacing.tick(client);
    var server = client.getCurrentServer();
    duels.tick(
        client.player != null
            && client.level != null
            && client.player.isSpectator()
            && server != null
            && server.ip.equals(session.server()));
    recording.tick(
        client,
        inputs.active() || pan.active() || automationTicks > 0 || videos.active() || docs.active());
    videos.tick(client);
    automationTicks = Math.max(0, automationTicks - 1);
    if (!inputs.active()) return;
    if (client.player == null || client.player.isDeadOrDying() || client.gui.screen() != null) {
      inputs.release();
      apply(client);
    } else {
      inputs.tick();
      apply(client);
    }
  }

  void disconnect(Minecraft client, UUID peer) {
    pan.disconnect(peer);
    if (!inputs.active()) return;
    inputs.disconnect(peer);
    apply(client);
  }

  void release(Minecraft client) {
    pan.cancel();
    docs.cancel(client);
    videos.cancel(client);
    duels.cancel();
    if (!inputs.active()) return;
    inputs.release();
    apply(client);
  }

  void startCaptures() {
    RenderCapture.install(videos, pacing);
    RenderCapture.installDocs(docs);
  }

  void closeCaptures(Minecraft client) {
    docs.cancel(client);
    docs.close();
    videos.cancel(client);
    RenderCapture.remove(videos);
    videos.close();
    duels.close();
    pacing.close();
  }

  private void requireWorld(Minecraft client) {
    var server = client.getCurrentServer();
    if (client.player == null
        || client.level == null
        || client.gameMode == null
        || server == null
        || !server.ip.equals(session.server())) {
      throw new IllegalStateException("Dedicated preview world is not ready");
    }
  }

  private CompletableFuture<Object> input(Minecraft client, UUID peer, JsonNode args) {
    Protocol.keys(args, Set.of("buttons", "ticks"));
    if (client.gui.screen() != null)
      throw new IllegalStateException("Close the screen before movement");
    var requested = args.required("buttons");
    if (!requested.isArray()) throw new IllegalArgumentException("buttons must be an array");
    var buttons = new HashSet<String>();
    for (var button : requested) {
      if (!button.isString()) throw new IllegalArgumentException("Invalid button");
      buttons.add(button.stringValue());
    }
    if (session.live() && (buttons.contains("attack") || buttons.contains("use"))) {
      throw new IllegalArgumentException("Live interactions are unavailable");
    }
    var result = inputs.start(peer, buttons, Protocol.integer(args, "ticks", 1, 100));
    apply(client);
    if (buttons.contains("attack")) KeyMapping.click(client.options.keyAttack.getDefaultKey());
    if (buttons.contains("use")) KeyMapping.click(client.options.keyUse.getDefaultKey());
    return result;
  }

  private void apply(Minecraft client) {
    var options = client.options;
    var keys =
        Map.of(
            "forward",
            options.keyUp,
            "back",
            options.keyDown,
            "left",
            options.keyLeft,
            "right",
            options.keyRight,
            "jump",
            options.keyJump,
            "sneak",
            options.keyShift,
            "sprint",
            options.keySprint,
            "attack",
            options.keyAttack,
            "use",
            options.keyUse);
    keys.forEach((name, key) -> key.setDown(inputs.buttons().contains(name)));
  }

  private static Object look(Minecraft client, JsonNode args) {
    Protocol.keys(args, Set.of("yaw", "pitch"));
    var player = java.util.Objects.requireNonNull(client.player);
    player.setYRot(Protocol.angle(args, "yaw", -360, 360));
    player.setXRot(Protocol.angle(args, "pitch", -90, 90));
    return "Camera updated";
  }

  private static Object hotbar(Minecraft client, JsonNode args) {
    Protocol.keys(args, Set.of("slot"));
    java.util.Objects.requireNonNull(client.player)
        .getInventory()
        .setSelectedSlot(Protocol.integer(args, "slot", 0, 8));
    return "Hotbar selected";
  }

  private static Object inventory(Minecraft client, JsonNode args) {
    Protocol.keys(args, Set.of("open"));
    var value = args.required("open");
    if (!value.isBoolean()) throw new IllegalArgumentException("open must be boolean");
    var player = java.util.Objects.requireNonNull(client.player);
    if (value.booleanValue()) {
      if (client.gui.screen() != null) throw new IllegalStateException("A screen is already open");
      client.gui.setScreen(new InventoryScreen(player));
    } else player.closeContainer();
    return "Inventory updated";
  }

  private static Object click(Minecraft client, JsonNode args) {
    Protocol.keys(args, Set.of("containerId", "stateId", "slot", "button", "mode"));
    var player = java.util.Objects.requireNonNull(client.player);
    var menu = player.containerMenu;
    if (client.gui.screen() == null
        || Protocol.integer(args, "containerId", 0, Integer.MAX_VALUE) != menu.containerId
        || Protocol.integer(args, "stateId", 0, Integer.MAX_VALUE) != menu.getStateId()) {
      throw new IllegalStateException("Container changed; inspect it again");
    }
    var slot = Protocol.integer(args, "slot", 0, menu.slots.size() - 1);
    var button = Protocol.integer(args, "button", 0, 1);
    var mode =
        switch (Protocol.text(args, "mode", 20)) {
          case "pickup" -> ContainerInput.PICKUP;
          case "quick_move" -> ContainerInput.QUICK_MOVE;
          default -> throw new IllegalArgumentException("Invalid click mode");
        };
    java.util.Objects.requireNonNull(client.gameMode)
        .handleContainerInput(menu.containerId, slot, button, mode, player);
    return "Container click sent";
  }

  private static Object close(Minecraft client, JsonNode args) {
    Protocol.keys(args, Set.of());
    var screen = client.gui.screen();
    if (screen != null) screen.onClose();
    return "Screen closed";
  }

  private static Object command(Minecraft client, JsonNode args) {
    Protocol.keys(args, Set.of("text"));
    var text = Protocol.text(args, "text", 256);
    if (text.indexOf('\n') != -1 || text.indexOf('\r') != -1 || text.startsWith("/")) {
      throw new IllegalArgumentException("Provide a command without slash or newlines");
    }
    java.util.Objects.requireNonNull(client.getConnection()).sendCommand(text);
    return "Command sent";
  }

  private Object interact(Minecraft client, Protocol.Request request) {
    var recovery = !request.arguments().isEmpty();
    if (!recovery) Protocol.keys(request.arguments(), Set.of());
    if (client.gui.screen() != null)
      throw new IllegalStateException("Close the screen to interact");
    if (!java.util.Objects.requireNonNull(client.getConnection()).hasClientLoaded())
      throw new IllegalStateException("Wait for the world loading handshake before interacting");
    var player = java.util.Objects.requireNonNull(client.player);
    var mode = java.util.Objects.requireNonNull(client.gameMode);
    var hit = client.hitResult;
    if (recovery) RecoveryTarget.verify(client, request, inputs.buttons());
    if (request.action().equals("attack")) {
      if (hit instanceof EntityHitResult entity) mode.attack(player, entity.getEntity());
      else if (hit instanceof BlockHitResult block
          && hit.getType() == net.minecraft.world.phys.HitResult.Type.BLOCK)
        mode.startDestroyBlock(block.getBlockPos(), block.getDirection());
      else throw new IllegalStateException("Aim at an entity or block");
    } else if (hit instanceof BlockHitResult block
        && hit.getType() == net.minecraft.world.phys.HitResult.Type.BLOCK) {
      mode.useItemOn(player, InteractionHand.MAIN_HAND, block);
    } else if (hit instanceof EntityHitResult entity) {
      mode.interact(player, entity.getEntity(), entity, InteractionHand.MAIN_HAND);
    } else mode.useItem(player, InteractionHand.MAIN_HAND);
    player.swing(InteractionHand.MAIN_HAND, SwingAnimation.DEFAULT, false);
    return "Interaction sent";
  }
}
