package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.messages.domain.VersionRanges;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.PluginManager;

/**
 * The client versions the server's protocol translators accept: ViaVersion for Java clients and
 * Geyser for Bedrock clients.
 *
 * <p>Neither is a TheStorm dependency: the Paper E2E harness runs without Geyser, and a server
 * without a translator really does accept only its own version (no ViaVersion) or no Bedrock
 * clients (no Geyser). An absent translator is therefore reported as absent, never guessed. When a
 * translator is enabled but its API cannot be read, the command fails loudly instead.
 */
public interface ClientVersions {

  /** Java versions ViaVersion knows, oldest first; empty when ViaVersion is not enabled. */
  Optional<List<VersionRanges.Known>> java();

  /** Bedrock versions Geyser accepts, oldest first; empty when Geyser is not enabled. */
  Optional<List<VersionRanges.Known>> bedrock();

  /** Reads ViaVersion and Geyser through their public APIs, by reflection. */
  static ClientVersions installed(PluginManager plugins) {
    return new Installed(plugins);
  }

  /** The reflective reader. The plugins load their API classes; TheStorm never links them. */
  final class Installed implements ClientVersions {

    private static final String VIA = "ViaVersion";
    private static final String GEYSER = "Geyser-Spigot";

    private final PluginManager plugins;

    Installed(PluginManager plugins) {
      this.plugins = plugins;
    }

    @Override
    public Optional<List<VersionRanges.Known>> java() {
      return enabled(VIA).map(Installed::viaVersions);
    }

    @Override
    public Optional<List<VersionRanges.Known>> bedrock() {
      return enabled(GEYSER).map(Installed::geyserVersions);
    }

    private Optional<Plugin> enabled(String name) {
      return Optional.ofNullable(plugins.getPlugin(name)).filter(Plugin::isEnabled);
    }

    /**
     * Every protocol ViaVersion knows ({@code getFullSupportedProtocolVersions}), marked supported
     * unless {@code block-versions} removed it from {@code getSupportedProtocolVersions}.
     */
    private static List<VersionRanges.Known> viaVersions(Plugin via) {
      try {
        var loader = via.getClass().getClassLoader();
        var api =
            Class.forName("com.viaversion.viaversion.api.Via", true, loader)
                .getMethod("getAPI")
                .invoke(null);
        var apiType = Class.forName("com.viaversion.viaversion.api.ViaAPI", true, loader);
        var known = collection(apiType.getMethod("getFullSupportedProtocolVersions").invoke(api));
        var supported = collection(apiType.getMethod("getSupportedProtocolVersions").invoke(api));
        var included =
            Class.forName(
                    "com.viaversion.viaversion.api.protocol.version.ProtocolVersion", true, loader)
                .getMethod("getIncludedVersions");
        var versions = new ArrayList<VersionRanges.Known>();
        for (var version : known) {
          versions.add(
              new VersionRanges.Known(
                  strings(included.invoke(version)), supported.contains(version)));
        }
        return List.copyOf(versions);
      } catch (ReflectiveOperationException | LinkageError | ClassCastException e) {
        throw new IllegalStateException("cannot read ViaVersion's supported versions", e);
      }
    }

    /** Geyser's {@code supportedBedrockVersions}, ordered by protocol number. */
    private static List<VersionRanges.Known> geyserVersions(Plugin geyser) {
      try {
        var loader = geyser.getClass().getClassLoader();
        var apiType = Class.forName("org.geysermc.geyser.api.GeyserApi", true, loader);
        var api = apiType.getMethod("api").invoke(null);
        var versionType =
            Class.forName("org.geysermc.geyser.api.util.MinecraftVersion", true, loader);
        var versionString = versionType.getMethod("versionString");
        var protocol = versionType.getMethod("protocolVersion");
        var versions = new ArrayList<BedrockVersion>();
        for (var version : collection(apiType.getMethod("supportedBedrockVersions").invoke(api))) {
          versions.add(
              new BedrockVersion(
                  (Integer) protocol.invoke(version), (String) versionString.invoke(version)));
        }
        return versions.stream()
            .sorted(Comparator.comparingInt(BedrockVersion::protocol))
            .map(version -> VersionRanges.Known.supported(version.name()))
            .toList();
      } catch (ReflectiveOperationException | LinkageError | ClassCastException e) {
        throw new IllegalStateException("cannot read Geyser's supported Bedrock versions", e);
      }
    }

    private static Collection<?> collection(Object value) {
      return (Collection<?>) value;
    }

    private static List<String> strings(Object value) {
      return collection(value).stream().map(String.class::cast).toList();
    }

    private record BedrockVersion(int protocol, String name) {}
  }
}
