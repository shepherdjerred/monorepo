plugins { id("storm.jooq-conventions") }

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/chat.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
