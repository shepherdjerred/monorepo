plugins { id("storm.jooq-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

// Catalog tests read these shipped files directly, outside the test classpath.
tasks.test {
  for (name in listOf("towns.yml", "heritage.yml", "parcels.yml", "skytravel.json")) {
    inputs
        .file(rootProject.file("../server/owned/plugins/TheStorm/$name"))
        .withPathSensitivity(PathSensitivity.RELATIVE)
  }
  inputs
      .file(rootProject.file("../tools/skylands/towers/approaches.json"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
}

dependencies {
  // Nation chat is available only when Chat's membership registry is installed.
  implementation(project(":chat"))
  // Town treasuries are economy accounts, paid through the Wallets port.
  implementation(project(":economy"))
  // Founding needs Governor I, and the owner's Governor level sets the claim limit.
  implementation(project(":tracks"))
  implementation(project(":mail"))
  implementation(project(":shops"))
  // Skylands publishes the buildings and roads that towns protects.
  implementation(project(":skylands"))
  // BlueMap is on the server; towns draw their claims on the web map.
  compileOnly(libs.findLibrary("bluemap-api").get())
  testImplementation(libs.findLibrary("bluemap-api").get())
  testImplementation(libs.findLibrary("mockito").get())
  compileOnly(libs.findLibrary("worldedit-bukkit").get())
  testImplementation(libs.findLibrary("worldedit-bukkit").get())
}
