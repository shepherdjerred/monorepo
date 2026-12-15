plugins { id("storm.jooq-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  implementation(project(":chat"))
  implementation(project(":skills"))
  implementation(project(":tracks"))
  implementation(project(":quests"))
  implementation(project(":arena"))
  implementation(project(":returning"))
  // LuckPerms is on the server; its recalculation events recheck permission titles.
  compileOnly(libs.findLibrary("luckperms-api").get())
  testImplementation(libs.findLibrary("luckperms-api").get())
  implementation(project(":snd"))
  implementation(project(":shops"))
}

tasks.test {
  inputs
      .file(layout.projectDirectory.file("../../../server/owned/plugins/TheStorm/titles.yml"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedTitlesConfig")
}
