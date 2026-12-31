plugins { id("storm.jooq-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  implementation(project(":chat"))
  implementation(project(":economy"))
  implementation(project(":towns"))
  implementation(project(":skills"))
  implementation(project(":tracks"))
  implementation(project(":quests"))
  implementation(project(":arena"))
  implementation(project(":snd"))
  implementation(project(":sndbots"))
  implementation(project(":essentials"))
  implementation(project(":shops"))
  implementation(project(":creative"))
  implementation(project(":mechanics"))
  implementation(project(":shards"))
  implementation(project(":spells"))
  implementation(project(":mobs"))
  implementation(project(":discord"))
  implementation(project(":qol"))
  implementation(project(":world"))
  implementation(project(":seasonal"))
  implementation(project(":returning"))
  implementation(project(":reset"))
  compileOnly(libs.findLibrary("luckperms-api").get())
  compileOnly(libs.findLibrary("grim").get()) { isTransitive = false }
  testImplementation(libs.findLibrary("luckperms-api").get())
  testImplementation(libs.findLibrary("grim").get()) { isTransitive = false }
  testImplementation(libs.findLibrary("mockito").get())
}

tasks.test {
  inputs
      .file(layout.projectDirectory.file("../../../server/owned/plugins/TheStorm/stats.yml"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedStatsConfig")
  inputs
      .file(layout.projectDirectory.file("../../../server/owned/plugins/TheStorm/kicks.yml"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedKicksConfig")
  inputs
      .file(layout.projectDirectory.file("../../../../storm-stats/contracts/ingest-v1.json"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ingestContract")
  inputs
      .file(layout.projectDirectory.file("../../../../storm-stats/contracts/ingest-samples.json"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ingestSamples")
}
