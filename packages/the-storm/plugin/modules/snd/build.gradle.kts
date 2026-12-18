plugins { id("storm.jooq-conventions") }

val versionCatalog = the<VersionCatalogsExtension>().named("libs")

dependencies {
  compileOnly(versionCatalog.findLibrary("luckperms-api").get())
  testImplementation(versionCatalog.findLibrary("luckperms-api").get())
  // Match rewards and kit purchases move Red Warfare credits through the economy module's Wallets
  // port.
  implementation(project(":economy"))
  // Lobbies and results are announced through the discord module's relay port.
  implementation(project(":discord"))
  // Lobbies, starts and results are announced in game through the messages module's port.
  implementation(project(":messages"))
  // Team and dead chat go through the chat module's membership, routing and taps.
  implementation(project(":chat"))
  // The typed jOOQ listener fixture exposes Settings' optional JAXB annotations to javac.
  testCompileOnly(libs.jaxb.api)
}

// The content tests parse the rwf config, kits and maps the server ships.
tasks.test {
  // Candidate visits prepare two disjoint yards concurrently. MockBukkit chunk snapshots allocate
  // blocks across the world's full height, so this fixture exceeds the shared 512m test heap.
  maxHeapSize = "1g"
  // MockBukkit materializes full-height chunk blocks for every snapshot. Bound world/ByteBuddy
  // state by recycling each worker after ten classes instead of sharing one across the whole
  // suite; a fresh JVM per class made rwf the slowest module (264s against 153-185s for ten,
  // which stays within the 1g heap). Retain the same complete test selection and noSkippedTests
  // gate; the shared conventions run several of these forks at once.
  forkEvery = 10
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/snd.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/rwf-archive.json"))
      .withPropertyName("archiveContract")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  // The bots' nav.sndnav artifacts are fetched build output this suite never reads; a rebake
  // still reaches it through nav-manifest.json and nav.summary.json.
  inputs
      .files(
          fileTree(rootProject.file("../server/owned/plugins/TheStorm/snd")) {
            exclude("**/nav.sndnav")
          },
      )
      .withPropertyName("shippedContent")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
