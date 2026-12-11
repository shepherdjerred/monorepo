package com.shepherdjerred.thestorm.stats.domain;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Optional;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Extracts the Mojang skin texture hash from a skin texture URL.
 *
 * <p>Mojang serves skins from {@code http(s)://textures.minecraft.net/texture/<hash>} where the
 * hash is lowercase hexadecimal (64 characters today). Anything else, including an uppercase hash,
 * is not a Mojang skin texture and yields no hash; the ingest contract treats {@code null} as "no
 * custom skin known".
 */
public final class SkinTextureHash {

  private static final String TEXTURE_HOST = "textures.minecraft.net";
  private static final String TEXTURE_PATH_PREFIX = "/texture/";
  private static final Pattern HASH = Pattern.compile("[0-9a-f]{16,64}");

  private SkinTextureHash() {}

  /** The hash of {@code url}, or empty when it is null or not a Mojang skin texture URL. */
  public static Optional<String> fromUrl(@Nullable String url) {
    if (url == null) {
      return Optional.empty();
    }
    URI uri;
    try {
      uri = new URI(url.strip());
    } catch (URISyntaxException notAUri) {
      return Optional.empty();
    }
    var scheme = uri.getScheme();
    var host = uri.getHost();
    var path = uri.getRawPath();
    if (scheme == null
        || !("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
        || host == null
        || !TEXTURE_HOST.equalsIgnoreCase(host)
        || uri.getPort() != -1
        || path == null
        || !path.startsWith(TEXTURE_PATH_PREFIX)) {
      return Optional.empty();
    }
    return Optional.of(path.substring(TEXTURE_PATH_PREFIX.length()))
        .filter(SkinTextureHash::isValid);
  }

  /** Whether {@code hash} is a well-formed texture hash: 16 to 64 lowercase hex characters. */
  public static boolean isValid(String hash) {
    return HASH.matcher(hash).matches();
  }
}
