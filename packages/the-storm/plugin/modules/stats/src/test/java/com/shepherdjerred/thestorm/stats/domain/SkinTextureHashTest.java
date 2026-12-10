package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

final class SkinTextureHashTest {

  private static final String HASH =
      "1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b";

  @Test
  void extractsTheHashFromHttpAndHttpsTextureUrls() {
    assertThat(SkinTextureHash.fromUrl("http://textures.minecraft.net/texture/" + HASH))
        .contains(HASH);
    assertThat(SkinTextureHash.fromUrl("https://textures.minecraft.net/texture/" + HASH))
        .contains(HASH);
    assertThat(SkinTextureHash.fromUrl("HTTPS://Textures.Minecraft.NET/texture/" + HASH))
        .contains(HASH);
  }

  @Test
  void acceptsTheDocumentedHashLengthBounds() {
    assertThat(SkinTextureHash.fromUrl("https://textures.minecraft.net/texture/" + "a".repeat(16)))
        .contains("a".repeat(16));
    assertThat(SkinTextureHash.fromUrl("https://textures.minecraft.net/texture/" + "f".repeat(65)))
        .isEmpty();
    assertThat(SkinTextureHash.fromUrl("https://textures.minecraft.net/texture/" + "a".repeat(15)))
        .isEmpty();
  }

  @Test
  void rejectsAnUppercaseHashRatherThanNormalisingIt() {
    assertThat(
            SkinTextureHash.fromUrl(
                "https://textures.minecraft.net/texture/"
                    + HASH.toUpperCase(java.util.Locale.ROOT)))
        .isEmpty();
  }

  @ParameterizedTest
  @NullSource
  @ValueSource(
      strings = {
        "",
        "   ",
        "not a url",
        "https://textures.minecraft.net/texture/",
        "https://textures.minecraft.net/texture/zzzz",
        "https://textures.minecraft.net/skin/1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b",
        "https://textures.minecraft.net/texture/1a4af718455d4aab528e7a61f86fa25e/extra",
        "https://evil.example/texture/1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b",
        "https://textures.minecraft.net.evil.example/texture/1a4af718455d4aab528e7a61f86fa25e",
        "ftp://textures.minecraft.net/texture/1a4af718455d4aab528e7a61f86fa25e",
        "https://textures.minecraft.net:8443/texture/1a4af718455d4aab528e7a61f86fa25e",
        "https://user@textures.minecraft.net/texture/1a4af718455d4aab528e7a61f86fa25e/../x"
      })
  void junkOrForeignUrlsHaveNoHash(String url) {
    assertThat(SkinTextureHash.fromUrl(url)).isEqualTo(Optional.empty());
  }
}
