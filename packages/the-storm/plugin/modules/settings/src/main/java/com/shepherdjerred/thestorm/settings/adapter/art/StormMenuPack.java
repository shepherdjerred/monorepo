package com.shepherdjerred.thestorm.settings.adapter.art;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Objects;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import me.chubbyduck.canvas.asset.Theme;
import me.chubbyduck.canvas.elements.Nodes;
import me.chubbyduck.canvas.pack.CanvasPack;
import me.chubbyduck.canvas.pack.CanvasPackBuilder;
import me.chubbyduck.canvas.pack.PackOptions;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Immutable metadata shared by the packaging task, publisher, and Paper pack request. */
public record StormMenuPack(String sha1, String sha256, String canvasVersion) {
  private static final String BASE = "https://public.sjer.red/the-storm/packs/sha256/";
  private static final JsonMapper JSON = JsonMapper.builder().build();

  /** Warm paper surfaces, dark ink and a teal selected tab. Keep the native focus outline. */
  public static final Theme FIELD_GUIDE =
      new Theme(
          "storm",
          new Theme.Palette(
              0xFFF6ECD3,
              0xFFEAD9B3,
              0xFF9C8258,
              0xFFF8DA92,
              0xFF503A28,
              0xFF382C25,
              0xFFFFF4D5,
              0xFFFFFCED,
              0xFFC5A572,
              0xFFB49462,
              0xFF816644,
              0xFF176761,
              0xFF48958A,
              0xFF216F64,
              0xFF0A4743,
              0xFF302821,
              0xFF5E513F,
              0xFFFFFAEC,
              0xFFD1C5B2,
              0xFF72624C),
          new Theme.Metrics(1, 1, 20, 20, 6));

  public StormMenuPack {
    if (!sha1.matches("[0-9a-f]{40}")
        || !sha256.matches("[0-9a-f]{64}")
        || !canvasVersion.matches("[0-9a-f]{40}")) {
      throw new IllegalArgumentException("Invalid Storm pack manifest");
    }
  }

  public UUID id() {
    return UUID.nameUUIDFromBytes(HexFormat.of().parseHex(sha256));
  }

  public String url() {
    return BASE + sha256 + ".zip";
  }

  public net.kyori.adventure.resource.ResourcePackInfo requestInfo() {
    return net.kyori.adventure.resource.ResourcePackInfo.resourcePackInfo(
        id(), java.net.URI.create(url()), sha1);
  }

  private ObjectNode json() {
    return JSON.createObjectNode()
        .put("id", id().toString())
        .put("sha1", sha1)
        .put("sha256", sha256)
        .put("canvasVersion", canvasVersion)
        .put("url", url());
  }

  public static StormMenuPack load() {
    try (var stream =
        Objects.requireNonNull(
            StormMenuPack.class.getResourceAsStream("/META-INF/storm-menu.json"))) {
      var tree = JSON.readTree(stream);
      var manifest =
          new StormMenuPack(
              tree.required("sha1").asString(),
              tree.required("sha256").asString(),
              tree.required("canvasVersion").asString());
      if (!manifest.json().equals(tree)) {
        throw new IllegalArgumentException("Storm pack metadata disagrees with its digest");
      }
      return manifest;
    } catch (IOException exception) {
      throw new UncheckedIOException(exception);
    }
  }

  /** The same pinned assets build the server's glyph atlas and the published pack. */
  public static CanvasPack generate() {
    var defaults = PackOptions.DEFAULT;
    var builder =
        new CanvasPackBuilder()
            .registerTheme(FIELD_GUIDE)
            .options(
                new PackOptions(defaults.minFormat(), defaults.maxFormat(), "The Storm", false));
    Nodes.defaults().forEach(builder::register);
    return builder.build();
  }

  /** Compare the final ZIP including the license. Canvas's raw ZIP has a different digest. */
  public CanvasPack verifiedAtlas() {
    var pack = generate();
    try (var notice =
        Objects.requireNonNull(
            StormMenuPack.class.getResourceAsStream("/META-INF/licenses/Canvas-MIT.txt"))) {
      var bytes = archive(pack, notice);
      if (!sha1.equals(hash("SHA-1", bytes)) || !sha256.equals(hash("SHA-256", bytes))) {
        throw new IllegalStateException(
            "Storm menu atlas differs from the published resource pack");
      }
      return pack;
    } catch (IOException exception) {
      throw new UncheckedIOException(exception);
    } catch (NoSuchAlgorithmException exception) {
      throw new IllegalStateException(exception);
    }
  }

  private static String hash(String algorithm, byte[] bytes) throws NoSuchAlgorithmException {
    return HexFormat.of().formatHex(MessageDigest.getInstance(algorithm).digest(bytes));
  }

  /** Carry the MIT notice with the downloadable assets as well as the plugin. */
  private static byte[] archive(CanvasPack pack, java.io.InputStream notice) throws IOException {
    var result = new ByteArrayOutputStream();
    try (var source = new ZipInputStream(new ByteArrayInputStream(pack.zip()));
        var target = new ZipOutputStream(result)) {
      for (var entry = source.getNextEntry(); entry != null; entry = source.getNextEntry()) {
        target.putNextEntry(fixedEntry(entry.getName()));
        source.transferTo(target);
        target.closeEntry();
      }
      target.putNextEntry(fixedEntry("Canvas-MIT.txt"));
      notice.transferTo(target);
      target.closeEntry();
    }
    return result.toByteArray();
  }

  private static ZipEntry fixedEntry(String name) {
    var entry = new ZipEntry(name);
    var start = java.time.LocalDateTime.of(1980, 1, 1, 0, 0);
    entry.setTimeLocal(start);
    // The first DOS instant also generates a UT extra field. Pin its Unix seconds too,
    // otherwise identical files get different checksums on a server outside UTC.
    entry.setExtra(
        java.nio.ByteBuffer.allocate(9)
            .order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .putShort((short) 0x5455)
            .putShort((short) 5)
            .put((byte) 1)
            .putInt(Math.toIntExact(start.toEpochSecond(java.time.ZoneOffset.UTC)))
            .array());
    return entry;
  }

  public static void main(String[] args) throws IOException, NoSuchAlgorithmException {
    var directory = Path.of(args[0]);
    byte[] bytes;
    try (var notice = Files.newInputStream(Path.of(args[2]))) {
      bytes = archive(generate(), notice);
    }
    var hash = hash("SHA-256", bytes);
    // Minecraft's resource pack request requires the SHA-1 of the final downloadable file.
    var sha1 = hash("SHA-1", bytes);
    var descriptor = new StormMenuPack(sha1, hash, args[1]);
    Files.createDirectories(directory);
    Files.write(directory.resolve("storm-menu.zip"), bytes);
    Files.write(directory.resolve("storm-menu.json"), JSON.writeValueAsBytes(descriptor.json()));
  }
}
