plugins { id("storm.jooq-conventions") }

dependencies {
  implementation(project(":chat"))
  implementation(project(":skills"))
  implementation(project(":tracks"))
  implementation(project(":quests"))
  implementation(project(":arena"))
}

tasks.test {
  inputs
      .file(layout.projectDirectory.file("../../../server/owned/plugins/TheStorm/titles.yml"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedTitlesConfig")
}
