plugins { id("storm.jooq-conventions") }

dependencies {
  // Ticket changes are posted through the discord module's relay port.
  implementation(project(":discord"))
}

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/tickets.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}

tasks.register<JavaExec>("reconcileSupportLinks") {
  classpath = sourceSets.main.get().runtimeClasspath
  mainClass.set("com.shepherdjerred.thestorm.tickets.adapter.db.SupportTicketReconcile")
}

tasks.register<JavaExec>("fenceSupportExport") {
  classpath = sourceSets.main.get().runtimeClasspath
  mainClass.set("com.shepherdjerred.thestorm.tickets.adapter.db.SupportTicketFence")
}
