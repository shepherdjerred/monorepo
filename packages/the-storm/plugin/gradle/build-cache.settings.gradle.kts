// Keep both builds on the same cache policy. CI gives each workflow its own local cache.
// A build can publish only with the writer identity. The server enforces the same split.
val remoteBuildCacheUrl = providers.environmentVariable("GRADLE_BUILD_CACHE_URL").orNull

if (remoteBuildCacheUrl != null) {
  val username =
      providers.environmentVariable("GRADLE_BUILD_CACHE_USERNAME").orNull
          ?: error("GRADLE_BUILD_CACHE_URL requires GRADLE_BUILD_CACHE_USERNAME")
  val writePassword = providers.environmentVariable("GRADLE_BUILD_CACHE_WRITE_PASSWORD").orNull
  val readPassword = providers.environmentVariable("GRADLE_BUILD_CACHE_READ_PASSWORD").orNull
  check((writePassword == null) != (readPassword == null)) {
    "GRADLE_BUILD_CACHE_URL requires exactly one of GRADLE_BUILD_CACHE_WRITE_PASSWORD " +
        "or GRADLE_BUILD_CACHE_READ_PASSWORD"
  }
  buildCache {
    remote<HttpBuildCache> {
      url = uri(remoteBuildCacheUrl)
      isAllowInsecureProtocol = false
      isAllowUntrustedServer = false
      isPush = writePassword != null
      credentials {
        this.username = username
        password = writePassword ?: readPassword
      }
    }
  }
}
