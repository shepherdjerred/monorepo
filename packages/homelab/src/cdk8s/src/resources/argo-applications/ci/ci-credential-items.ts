export const CI_CREDENTIAL_ITEMS = [
  {
    secretName: "ci-delivery-archive-credentials",
    itemId: "abfkcnjps6pydr4x7gzs76h62i",
  },
  {
    secretName: "ci-delivery-credentials",
    itemId: "mrvxxnlx3rk6dlfmkxgdfqio5e",
  },
  {
    secretName: "ci-seaweedfs-credentials",
    itemId: "quqpki5jgjf4pc5lotdbxxkep4",
  },
  {
    secretName: "dockerhub-pull-woodpecker-ci",
    itemId: "ngzmppq52zm7sii6ato2mv3sbi",
    type: "kubernetes.io/dockerconfigjson",
  },
  {
    secretName: "ci-dockerhub-publisher-credentials",
    itemId: "mqgjqj7xmludkliupnmm2aic6y",
  },
  { secretName: "ci-github-credentials", itemId: "3kwpfoyzu6a7icnm7jg7dn7scy" },
  {
    secretName: "ci-turbo-cache-credentials",
    itemId: "mzvcz4pqqbda75ufu7l5myd4ey",
  },
  {
    secretName: "ci-gradle-build-cache-credentials",
    itemId: "mgrgtspxfe4yomgfj47bzglwme",
  },
  { secretName: "ci-npm-credentials", itemId: "4fmd5otmvwcpsrxjaptrloppvu" },
  {
    secretName: "ci-release-openai-credentials",
    itemId: "2r6nqphyvaegtnbjgcg4avff3m",
  },
  // The release refiner's llm-gateway virtual key (`ci-release-refiner`).
  {
    secretName: "ci-release-llm-gateway-credentials",
    itemId: "ok5jtcwiepufovl727idznvbyq",
  },
  {
    secretName: "ci-chartmuseum-basic-auth",
    itemId: "wwoism5fsvmbisv4ef47yxqy2i",
  },
  {
    secretName: "ci-test-engine-credentials",
    itemId: "dgsajhkxf7r3u5qwqjup3plo7m",
  },
] as const;

/**
 * CI's npm publish item (field NPM_TOKEN); Delivery's npm channels publish
 * with it too. Read from the boundary list, where `check-ci-env` requires a
 * literal item id, so both consumers move together.
 */
export const CI_NPM_CREDENTIALS_ITEM = ciCredentialItem("ci-npm-credentials");

/** The scoped Docker Hub publisher item used by CI and protected image refresh. */
export const CI_DOCKERHUB_PUBLISHER_ITEM = ciCredentialItem(
  "ci-dockerhub-publisher-credentials",
);

/**
 * First-party `ci-cache` reads its Gradle and sccache WebDAV Basic Auth
 * passwords from the same item CI's per-step grants read (fields
 * GRADLE_BUILD_CACHE_READ_PASSWORD and GRADLE_BUILD_CACHE_WRITE_PASSWORD), so a
 * rotation changes both sides.
 */
export const CI_GRADLE_BUILD_CACHE_ITEM = ciCredentialItem(
  "ci-gradle-build-cache-credentials",
);

/**
 * First-party `test-engine` reads `TEST_ENGINE_INGEST_TOKEN` from the same item
 * CI step grants read, so a rotation changes both sides.
 */
export const CI_TEST_ENGINE_INGEST_ITEM = ciCredentialItem(
  "ci-test-engine-credentials",
);

function ciCredentialItem(
  secretName: (typeof CI_CREDENTIAL_ITEMS)[number]["secretName"],
): string {
  const item = CI_CREDENTIAL_ITEMS.find(
    (entry) => entry.secretName === secretName,
  );
  if (item === undefined)
    throw new Error(`CI credential boundary declares no ${secretName}`);
  return item.itemId;
}
