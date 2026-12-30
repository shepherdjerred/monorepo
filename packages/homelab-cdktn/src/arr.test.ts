import { expect, test } from "vitest";
import { z } from "zod";
import {
  ProviderBlocksSchema,
  ResourcesSchema,
  VersionedTerraformSchema,
  useSynthesizedApp,
} from "#src/testing.ts";

const SecretVariableSchema = z.looseObject({
  sensitive: z.literal(true),
  type: z.literal("string"),
  validation: z.array(
    z.strictObject({
      condition: z.string(),
      error_message: z.string(),
    }),
  ),
});

const IndexerFieldSchema = z.looseObject({
  name: z.string(),
  bool_value: z.boolean().optional(),
  number_value: z.number().optional(),
  text_value: z.string().optional(),
  sensitive_value: z.string().optional(),
});

const IndexerSchema = z.looseObject({
  config_contract: z.string(),
  enable: z.boolean(),
  fields: z.array(IndexerFieldSchema),
  implementation: z.string(),
  priority: z.number(),
  lifecycle: z.strictObject({ ignore_changes: z.array(z.string()) }).optional(),
});

const ConfigurationSchema = z.looseObject({
  terraform: VersionedTerraformSchema.extend({
    encryption: z.unknown().optional(),
  }),
  provider: ProviderBlocksSchema,
  variable: z.record(z.string(), SecretVariableSchema),
  locals: z.strictObject({
    arr_api_keys: z.record(z.string(), z.string()),
  }),
  resource: ResourcesSchema,
});

const readStack = useSynthesizedApp();
const arr = () => readStack("arr", ConfigurationSchema);

const EXPECTED_SECRET_MAP: Record<string, string> = {
  radarr: "radarr_api_key",
  sonarr: "sonarr_api_key",
  prowlarr: "prowlarr_api_key",
  qbittorrent: "qbittorrent_password",
  privatehd_password: "privatehd_password",
  privatehd_pid: "privatehd_pid",
  avistaz_password: "avistaz_password",
  avistaz_pid: "avistaz_pid",
  animez_password: "animez_password",
  animez_pid: "animez_pid",
};

test("arr validates every secret variable as sensitive non-empty and wires local.arr_api_keys", () => {
  const { variable, locals } = arr();

  expect(Object.keys(variable).toSorted()).toEqual(
    Object.values(EXPECTED_SECRET_MAP).toSorted(),
  );
  for (const [slug, varName] of Object.entries(EXPECTED_SECRET_MAP)) {
    expect(locals.arr_api_keys[slug]).toBe(`\${var.${varName}}`);
    expect(variable[varName]?.validation).toEqual([
      {
        condition: `\${(length(var.${varName}) > 0)}`,
        error_message: `${varName} must be non-empty (set ${varName.toUpperCase()} / TF_VAR_${varName}).`,
      },
    ]);
  }
});

test("arr keeps its resource addresses, root folders, and qBittorrent download clients", () => {
  const { resource } = arr();

  expect(Object.keys(resource).toSorted()).toEqual([
    "prowlarr_application",
    "prowlarr_download_client",
    "prowlarr_indexer",
    "radarr_download_client",
    "radarr_root_folder",
    "sonarr_download_client",
    "sonarr_root_folder",
  ]);

  expect(resource["radarr_root_folder"]).toEqual({
    movies: { path: "/movies" },
  });
  expect(resource["sonarr_root_folder"]).toEqual({ tv: { path: "/tv" } });

  // All three download clients keep the overridden logical ID `qbittorrent` and
  // pull credentials from local.arr_api_keys["qbittorrent"].
  const clients = [
    ["radarr_download_client", "movie_category", "radarr"],
    ["sonarr_download_client", "tv_category", "tv-sonarr"],
    ["prowlarr_download_client", "category", "prowlarr"],
  ] as const;

  for (const [type, categoryKey, categoryValue] of clients) {
    expect(Object.keys(resource[type] ?? {})).toEqual(["qbittorrent"]);
    expect(resource[type]?.["qbittorrent"], type).toMatchObject({
      config_contract: "QBittorrentSettings",
      enable: true,
      host: "media-qbittorrent-service",
      port: 8080,
      use_ssl: false,
      username: "jerred",
      password: '${local.arr_api_keys["qbittorrent"]}',
      [categoryKey]: categoryValue,
    });
  }
});

test("prowlarr applications sync Radarr and Sonarr with their own API keys", () => {
  const { resource } = arr();
  const apps = resource["prowlarr_application"] ?? {};

  expect(Object.keys(apps).toSorted()).toEqual(["radarr", "sonarr"]);
  expect(apps["radarr"]).toMatchObject({
    api_key: '${local.arr_api_keys["radarr"]}',
    base_url: "http://media-radarr-service:7878",
    prowlarr_url: "http://media-prowlarr-service:9696",
    sync_level: "fullSync",
  });
  expect(apps["sonarr"]).toMatchObject({
    api_key: '${local.arr_api_keys["sonarr"]}',
    base_url: "http://media-sonarr-service:8989",
    prowlarr_url: "http://media-prowlarr-service:9696",
    sync_level: "fullSync",
  });
});

test("public indexers ignore Cardigann field drift while AvistaZ trackers wire sensitive credentials", () => {
  const { resource } = arr();
  const indexers = resource["prowlarr_indexer"] ?? {};

  expect(Object.keys(indexers).toSorted()).toEqual([
    "animez",
    "avistaz",
    "knaben",
    "magnetdownload",
    "privatehd",
    "the_pirate_bay",
  ]);

  for (const id of ["knaben", "magnetdownload", "the_pirate_bay"]) {
    const indexer = IndexerSchema.parse(indexers[id]);
    expect(indexer.enable, id).toBe(true);
    expect(indexer.priority, id).toBe(25);
    expect(indexer.lifecycle, id).toEqual({ ignore_changes: ["fields"] });
  }

  for (const id of ["privatehd", "avistaz", "animez"]) {
    const indexer = IndexerSchema.parse(indexers[id]);
    expect(indexer.config_contract, id).toBe("AvistazSettings");
    expect(indexer.enable, id).toBe(true);
    expect(indexer.priority, id).toBe(1);
    expect(indexer.lifecycle, id).toBeUndefined();

    const byName = new Map(indexer.fields.map((field) => [field.name, field]));
    expect(byName.get("password"), `${id}.password`).toEqual({
      name: "password",
      sensitive_value: `\${local.arr_api_keys["${id}_password"]}`,
    });
    expect(byName.get("pid"), `${id}.pid`).toEqual({
      name: "pid",
      sensitive_value: `\${local.arr_api_keys["${id}_pid"]}`,
    });
    expect(byName.get("torrentBaseSettings.seedRatio")?.number_value, id).toBe(
      3,
    );
  }
});

test("arr reaches its providers over the tailnet and keeps its lock constraints", () => {
  const { terraform, provider, ...rest } = arr();

  expect(provider["radarr"]).toEqual([
    {
      url: "https://radarr.tailnet-1a49.ts.net",
      api_key: '${local.arr_api_keys["radarr"]}',
    },
  ]);
  expect(provider["sonarr"]).toEqual([
    {
      url: "https://sonarr.tailnet-1a49.ts.net",
      api_key: '${local.arr_api_keys["sonarr"]}',
    },
  ]);
  expect(provider["prowlarr"]).toEqual([
    {
      url: "https://prowlarr.tailnet-1a49.ts.net",
      api_key: '${local.arr_api_keys["prowlarr"]}',
    },
  ]);
  expect(terraform).toMatchObject({
    required_version: ">= 1.6.0",
    required_providers: {
      radarr: { source: "devopsarr/radarr", version: "~> 2.0" },
      sonarr: { source: "devopsarr/sonarr", version: "~> 3.0" },
      prowlarr: { source: "devopsarr/prowlarr", version: "~> 3.0" },
    },
  });
  expect(terraform.encryption).toBeUndefined();
  expect(Object.keys(rest).toSorted()).toEqual([
    "locals",
    "resource",
    "variable",
  ]);
});
