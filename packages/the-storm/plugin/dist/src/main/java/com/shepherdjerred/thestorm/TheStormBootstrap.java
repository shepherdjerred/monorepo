package com.shepherdjerred.thestorm;

import com.shepherdjerred.thestorm.skylands.adapter.resource.NativeSkyAssetSource;
import com.shepherdjerred.thestorm.skylands.app.SkylandsAssets;
import io.papermc.paper.datapack.Datapack;
import io.papermc.paper.datapack.DatapackRegistrar;
import io.papermc.paper.plugin.bootstrap.BootstrapContext;
import io.papermc.paper.plugin.bootstrap.PluginBootstrap;
import io.papermc.paper.plugin.bootstrap.PluginProviderContext;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.Objects;
import net.kyori.adventure.text.Component;
import org.jspecify.annotations.Nullable;

/**
 * Registers the plugin datapack before worlds load. It keeps {@code minecraft:story/iron_tools}
 * ("Isn't It Iron Pick?") from toasting or announcing, because the starter kit hands every new
 * player an iron pickaxe, and it adds The Storm advancements and client shortcuts under {@code
 * thestorm:}.
 *
 * <p>Paper 26.2 compares plugin-pack titles while selecting datapacks, before the registry exists.
 * A second plugin pack makes that comparison throw, and the CI smoke image still runs that build,
 * so all custom entries live in this one pack. The shortcut tags are synced during configuration;
 * the shortcut command applies the runtime rollout before opening a screen.
 */
public final class TheStormBootstrap implements PluginBootstrap {
  private @Nullable SkylandsAssets skylandsAssets;

  static final String PACK_META = "/datapacks/quiet-iron-pick/pack.mcmeta";

  @Override
  public void bootstrap(BootstrapContext context) {
    // Paper calls bootstrap on ServerMain before creating its ticking Server thread.
    skylandsAssets = NativeSkyAssetSource.read();
    context
        .getLifecycleManager()
        .registerEventHandler(
            LifecycleEvents.DATAPACK_DISCOVERY, event -> discover(event.registrar()));
  }

  @Override
  public TheStormPlugin createPlugin(PluginProviderContext context) {
    var prepared =
        Objects.requireNonNull(skylandsAssets, "Skylands resources were not bootstrapped");
    context
        .getLogger()
        .info(
            "Prepared {} native Skylands resources before server startup", prepared.keys().size());
    return new TheStormPlugin(prepared);
  }

  private static void discover(DatapackRegistrar registrar) {
    discover(
        registrar,
        new Pack(
            packRoot(),
            "quiet_iron_pick",
            "Quiet iron pick",
            true,
            "the quiet iron pick datapack was rejected",
            "the quiet iron pick datapack could not be read"));
  }

  /** A datapack registered before worlds load. {@code top} pins it above vanilla packs. */
  private record Pack(
      URI root, String id, String title, boolean top, String rejected, String unreadable) {}

  private static void discover(DatapackRegistrar registrar, Pack pack) {
    try {
      var discovered =
          registrar.discoverPack(
              pack.root(),
              pack.id(),
              config -> {
                config.title(Component.text(pack.title()));
                config.autoEnableOnServerStart(true);
                if (pack.top()) {
                  config.position(true, Datapack.Position.TOP);
                }
              });
      if (discovered == null) {
        throw new IllegalStateException(pack.rejected());
      }
    } catch (IOException failure) {
      throw new UncheckedIOException(pack.unreadable(), failure);
    }
  }

  /** The quiet iron-pick directory that contains {@code pack.mcmeta}. */
  static URI packRoot() {
    return resourceRoot(PACK_META, "quiet iron pick datapack URI");
  }

  private static URI resourceRoot(String metaPath, String uriProblem) {
    var meta = TheStormBootstrap.class.getResource(metaPath);
    if (meta == null) {
      throw new IllegalStateException("missing " + metaPath);
    }
    try {
      return packRoot(meta.toURI());
    } catch (URISyntaxException failure) {
      throw new IllegalStateException(uriProblem, failure);
    }
  }

  /**
   * Parent directory of a {@code pack.mcmeta} URI. A packaged plugin resource is an opaque {@code
   * jar:} URI, and {@link URI#resolve} on an opaque URI returns the relative argument unchanged.
   */
  static URI packRoot(URI meta) {
    var text = meta.toString();
    var file = "pack.mcmeta";
    if (!text.endsWith("/" + file)) {
      throw new IllegalStateException("datapack URI");
    }
    return URI.create(text.substring(0, text.length() - file.length()));
  }
}
