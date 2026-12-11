package com.shepherdjerred.thestorm.core.commands;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.JarURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.jar.JarFile;

/**
 * Reads every {@code commands/*.yml} resource visible to a class loader, whether it sits in a
 * directory (tests) or inside a jar (the shaded plugin).
 */
final class CatalogResources {

  private static final String PREFIX = CommandCatalog.FOLDER + "/";

  private CatalogResources() {}

  /** Each catalog resource's {@code commands/<file>.yml} name and contents. */
  static Map<String, String> read(ClassLoader loader) {
    var locations = new java.util.ArrayList<URL>();
    try {
      locations.addAll(Collections.list(loader.getResources(CommandCatalog.FOLDER)));
      // A jar without directory entries is only found through a file inside it.
      locations.addAll(Collections.list(loader.getResources(PREFIX + CommandCatalog.CATEGORIES)));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    var files = new TreeMap<String, String>();
    var seen = new HashSet<String>();
    for (var url : locations) {
      merge(files, at(url, seen));
    }
    return files;
  }

  /** The catalog files at one location, or none when that location was already read. */
  private static Map<String, String> at(URL url, Set<String> seen) {
    return switch (url.getProtocol()) {
      case "file" ->
          url.getPath().endsWith(PREFIX + CommandCatalog.CATEGORIES) || !seen.add(url.toString())
              ? Map.of()
              : directory(url);
      case "jar" -> {
        var root = jarRoot(url);
        yield seen.add(root.toString()) ? jar(root) : Map.of();
      }
      default -> throw new IllegalStateException("Unsupported catalog location " + url);
    };
  }

  private static void merge(Map<String, String> files, Map<String, String> found) {
    for (var file : found.entrySet()) {
      var previous = files.putIfAbsent(file.getKey(), file.getValue());
      if (previous != null && !previous.equals(file.getValue()))
        throw new IllegalStateException("Two different " + file.getKey() + " resources");
    }
  }

  /** The jar's root ({@code jar:file:...!/}); an entry URL fails to open if the entry is absent. */
  private static URL jarRoot(URL url) {
    var spec = url.toString();
    try {
      return new URI(spec.substring(0, spec.indexOf("!/") + 2)).toURL();
    } catch (URISyntaxException | IOException e) {
      throw new IllegalStateException("Unreadable catalog location " + url, e);
    }
  }

  private static Map<String, String> directory(URL url) {
    var files = new TreeMap<String, String>();
    try (var listing = Files.list(Path.of(url.toURI()))) {
      for (var path : listing.toList()) {
        var name = path.getFileName().toString();
        if (Files.isRegularFile(path) && name.endsWith(".yml"))
          files.put(PREFIX + name, Files.readString(path, StandardCharsets.UTF_8));
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    } catch (URISyntaxException e) {
      throw new IllegalStateException("Unreadable catalog folder " + url, e);
    }
    return files;
  }

  private static Map<String, String> jar(URL root) {
    var files = new TreeMap<String, String>();
    try {
      var connection = (JarURLConnection) root.openConnection();
      // A cached JarFile is shared with the class loader; closing it must not close theirs.
      connection.setUseCaches(false);
      try (JarFile jar = connection.getJarFile()) {
        for (var entry : Collections.list(jar.entries())) {
          var name = entry.getName();
          if (entry.isDirectory() || !name.startsWith(PREFIX) || !name.endsWith(".yml")) continue;
          if (name.indexOf('/', PREFIX.length()) >= 0) continue;
          try (InputStream input = jar.getInputStream(entry)) {
            files.put(name, new String(input.readAllBytes(), StandardCharsets.UTF_8));
          }
        }
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return files;
  }

  /** The categories file's contents, which must be present. */
  static String categories(Map<String, String> files) {
    var categories = files.get(PREFIX + CommandCatalog.CATEGORIES);
    if (categories == null)
      throw new IllegalStateException("Missing " + PREFIX + CommandCatalog.CATEGORIES);
    return categories;
  }

  /** Every module file, without the categories file. */
  static Map<String, String> modules(Map<String, String> files) {
    var modules = new TreeMap<>(files);
    modules.remove(PREFIX + CommandCatalog.CATEGORIES);
    return modules;
  }
}
