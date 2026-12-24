import { describe, expect, test } from "vitest";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import {
  CLIENT_ONLY_ERRORS_PROJECTS,
  errorsProjectNamespaces,
} from "./errors-projects.ts";

describe("errorsProjectNamespaces", () => {
  test("uses the service that declares the project, not its ops group", () => {
    const group = new ServiceIndex().byBugsinkProject("velero-plugin");
    expect(group?.namespaces[0]).toBe("openebs");
    expect(errorsProjectNamespaces("velero-plugin")).toEqual(["velero"]);
  });

  test("covers every environment of the service", () => {
    expect(errorsProjectNamespaces("scout-for-lol")).toEqual([
      "scout-beta",
      "scout-prod",
    ]);
    expect(errorsProjectNamespaces("starlight")).toEqual([
      "starlight-karma-bot-beta",
      "starlight-karma-bot-prod",
    ]);
  });

  test("has no namespace for client-only, static-site and unowned projects", () => {
    for (const slug of [
      ...CLIENT_ONLY_ERRORS_PROJECTS,
      "sjerred",
      "better-skill-capped",
      "clauderon",
    ]) {
      expect(errorsProjectNamespaces(slug), slug).toEqual([]);
    }
  });

  test("every client-only project is one the catalog declares", () => {
    const services = new ServiceIndex();
    for (const slug of CLIENT_ONLY_ERRORS_PROJECTS) {
      expect(services.byBugsinkProject(slug), slug).toBeDefined();
    }
  });
});
