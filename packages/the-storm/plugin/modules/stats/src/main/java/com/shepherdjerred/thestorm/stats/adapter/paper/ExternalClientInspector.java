package com.shepherdjerred.thestorm.stats.adapter.paper;

import java.lang.reflect.Method;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Optional runtime bridge to ViaVersion and Geyser APIs for accurate pre-translation client
 * protocol versions and real Bedrock RTT ping without adding hard compile-time plugin dependencies.
 */
public interface ExternalClientInspector {

  /** Real client protocol number reported by ViaVersion, when installed and known. */
  OptionalInt viaProtocolVersion(UUID playerUuid);

  /** Real Bedrock client ping (milliseconds) reported by Geyser, when installed and connected. */
  OptionalInt bedrockPingMs(UUID playerUuid);

  /** Real Bedrock client version string reported by Geyser, when installed and connected. */
  Optional<String> bedrockVersion(UUID playerUuid);

  /** Default reflective bridge backed by ViaVersion and Geyser when present on the server. */
  static ExternalClientInspector runtime() {
    return ReflectiveBridge.INSTANCE;
  }

  /** No-op implementation for isolated unit tests. */
  static ExternalClientInspector none() {
    return NoOp.INSTANCE;
  }

  enum NoOp implements ExternalClientInspector {
    INSTANCE;

    @Override
    public OptionalInt viaProtocolVersion(UUID playerUuid) {
      return OptionalInt.empty();
    }

    @Override
    public OptionalInt bedrockPingMs(UUID playerUuid) {
      return OptionalInt.empty();
    }

    @Override
    public Optional<String> bedrockVersion(UUID playerUuid) {
      return Optional.empty();
    }
  }

  final class ReflectiveBridge implements ExternalClientInspector {
    static final ReflectiveBridge INSTANCE = new ReflectiveBridge();

    private volatile @Nullable ViaHandles via;
    private volatile boolean viaChecked;
    private volatile @Nullable GeyserHandles geyser;
    private volatile boolean geyserChecked;

    private ReflectiveBridge() {}

    @Override
    public OptionalInt viaProtocolVersion(UUID playerUuid) {
      var handles = resolveVia();
      if (handles == null) {
        return OptionalInt.empty();
      }
      try {
        var api = handles.getApi().invoke(null);
        if (api == null) {
          return OptionalInt.empty();
        }
        var version = handles.getPlayerVersion().invoke(api, playerUuid);
        if (version instanceof Integer protocol && protocol > 0) {
          return OptionalInt.of(protocol);
        }
      } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) {
        return OptionalInt.empty();
      }
      return OptionalInt.empty();
    }

    @Override
    public OptionalInt bedrockPingMs(UUID playerUuid) {
      var handles = resolveGeyser();
      if (handles == null) {
        return OptionalInt.empty();
      }
      try {
        var connection = geyserConnection(handles, playerUuid);
        if (connection == null) {
          return OptionalInt.empty();
        }
        var ping = handles.ping().invoke(connection);
        if (ping instanceof Integer ms && ms >= 0) {
          return OptionalInt.of(ms);
        }
      } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) {
        return OptionalInt.empty();
      }
      return OptionalInt.empty();
    }

    @Override
    public Optional<String> bedrockVersion(UUID playerUuid) {
      var handles = resolveGeyser();
      if (handles == null || handles.version() == null) {
        return Optional.empty();
      }
      try {
        var connection = geyserConnection(handles, playerUuid);
        if (connection == null) {
          return Optional.empty();
        }
        var version = handles.version().invoke(connection);
        if (version instanceof String text) {
          var trimmed = text.strip();
          if (!trimmed.isEmpty()) {
            return Optional.of(trimmed.length() > 32 ? trimmed.substring(0, 32) : trimmed);
          }
        }
      } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) {
        return Optional.empty();
      }
      return Optional.empty();
    }

    private static @Nullable Object geyserConnection(GeyserHandles handles, UUID playerUuid)
        throws ReflectiveOperationException {
      var api = handles.api().invoke(null);
      if (api == null) {
        return null;
      }
      return handles.connectionByUuid().invoke(api, playerUuid);
    }

    private @Nullable ViaHandles resolveVia() {
      if (viaChecked) {
        return via;
      }
      synchronized (this) {
        if (viaChecked) {
          return via;
        }
        try {
          var viaClass = Class.forName("com.viaversion.viaversion.api.Via");
          var getApi = viaClass.getMethod("getAPI");
          var apiType = getApi.getReturnType();
          var getPlayerVersion = apiType.getMethod("getPlayerVersion", UUID.class);
          via = new ViaHandles(getApi, getPlayerVersion);
        } catch (ReflectiveOperationException | LinkageError ignored) {
          via = null;
        }
        viaChecked = true;
        return via;
      }
    }

    private @Nullable GeyserHandles resolveGeyser() {
      if (geyserChecked) {
        return geyser;
      }
      synchronized (this) {
        if (geyserChecked) {
          return geyser;
        }
        try {
          var geyserApiClass = Class.forName("org.geysermc.geyser.api.GeyserApi");
          var apiMethod = geyserApiClass.getMethod("api");
          var connectionByUuid = geyserApiClass.getMethod("connectionByUuid", UUID.class);
          var connectionType = connectionByUuid.getReturnType();
          var pingMethod = connectionType.getMethod("ping");
          Method versionMethod;
          try {
            versionMethod = connectionType.getMethod("version");
          } catch (NoSuchMethodException ignored) {
            versionMethod = null;
          }
          geyser = new GeyserHandles(apiMethod, connectionByUuid, pingMethod, versionMethod);
        } catch (ReflectiveOperationException | LinkageError ignored) {
          geyser = null;
        }
        geyserChecked = true;
        return geyser;
      }
    }

    private record ViaHandles(Method getApi, Method getPlayerVersion) {}

    private record GeyserHandles(
        Method api, Method connectionByUuid, Method ping, @Nullable Method version) {}
  }
}
