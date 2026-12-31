import {
  assertKnownContextReferences,
  assertKnownRelationshipPeople,
  buildAliasIndex,
  formatCurrentRelationships,
  normalizeAlias,
} from "./bundle-helpers.ts";
import { readDirBundleFiles, readDirGraphFiles } from "./dir-files.ts";
import { createFriendContextResolver as createResolver } from "./friend-context.ts";
import {
  createSignedStore,
  resolveEnvS3Config,
  type GlitterContextFetch,
} from "./s3-http.ts";
import {
  readManifestAndBundleFiles,
  readManifestAndGraphFiles,
  serializeJsonBytes,
  writeVerifiedBundleToStore,
} from "./s3-store.ts";
import {
  GenerationStateDocumentSchema,
  LoreDocumentSchema,
  PeopleDocumentSchema,
  RelationshipsDocumentSchema,
  StyleCardV2Schema,
  StyleCardsDocumentSchema,
  type FriendContextResult,
  type GenerationStateDocument,
  type GenerationStateEntry,
  type GlitterContextManifest,
  type LoreDocument,
  type PeopleDocument,
  type Person,
  type PersonReferenceResolution,
  type RelationshipEvent,
  type RelationshipsDocument,
  type StyleCard,
  type StyleCardsDocument,
  type StylePromptContext,
} from "./schema.ts";

export const GLITTER_CONTEXT_DEFAULT_BUCKET = "glitter-discord-corpus";
export const GLITTER_CONTEXT_DEFAULT_PREFIX = "context/current";
export const GLITTER_CONTEXT_SNAPSHOTS_PREFIX = "context/snapshots";
export const GLITTER_CONTEXT_DEFAULT_ENDPOINT =
  "https://seaweedfs-s3.tailnet-1a49.ts.net";
export const GLITTER_CONTEXT_DEFAULT_REGION = "us-east-1";

export type GlitterContextS3Config = {
  endpoint: string;
  bucket: string;
  prefix?: string | undefined;
  region?: string | undefined;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  forcePathStyle?: boolean | undefined;
  fetch?: GlitterContextFetch | undefined;
  signal?: AbortSignal | undefined;
};

export type GlitterContextObjectStore = {
  getObjectBytes: (key: string) => Promise<Uint8Array | undefined>;
  putObjectBytes?: (
    key: string,
    body: Uint8Array,
    contentType: string,
  ) => Promise<void>;
};

export type FriendContextResolver = {
  resolvePersonReference: (reference: unknown) => PersonReferenceResolution;
  getFriendContext: (input: unknown) => FriendContextResult;
};

export type GlitterContextRawBundle = {
  peopleDocument: unknown;
  relationshipsDocument: unknown;
  loreDocument: unknown;
  generationStateDocument: unknown;
  styleCards: Record<string, unknown>;
};

export type GlitterGraphRawBundle = {
  peopleDocument: unknown;
  relationshipsDocument: unknown;
};

export type GlitterGraphBundle = {
  peopleDocument: PeopleDocument;
  relationshipsDocument: RelationshipsDocument;
  people: Person[];
  relationshipEvents: RelationshipEvent[];
  currentRelationships: RelationshipEvent[];
  getPerson: (value: string) => Person | undefined;
  getRelationshipHistory: (
    firstPersonId: string,
    secondPersonId: string,
  ) => RelationshipEvent[];
  relationshipContextText: () => string;
};

export type GlitterContextBundle = GlitterGraphBundle & {
  loreDocument: LoreDocument;
  generationStateDocument: GenerationStateDocument;
  generationState: GenerationStateEntry[];
  friendGroupHistory: string;
  styleCards: StyleCardsDocument;
  createFriendContextResolver: () => FriendContextResolver;
  resolvePersonReference: (reference: unknown) => PersonReferenceResolution;
  getFriendContext: (input: unknown) => FriendContextResult;
  getStyleCard: (value: string) => StyleCard | undefined;
  getStylePromptContext: (value: string) => StylePromptContext | undefined;
  listStyleCardNames: () => string[];
};

export type LoadedGlitterContext = GlitterContextBundle & {
  manifest: GlitterContextManifest;
};

export type LoadedGlitterGraph = GlitterGraphBundle & {
  manifest: GlitterContextManifest;
};

export type PublishGlitterContextResult = {
  manifest: GlitterContextManifest;
  manifestSha256: string;
  snapshotPrefix: string;
  currentPrefix: string;
  writtenKeys: string[];
};

export function createFriendContextResolver(
  source: unknown,
): FriendContextResolver {
  return createResolver(source);
}

export function styleCardToPromptContext(
  styleCard: StyleCard,
): StylePromptContext | undefined {
  const result = StyleCardV2Schema.safeParse(styleCard);
  if (!result.success) {
    return undefined;
  }
  const {
    coverage: _coverage,
    schemaVersion: _schemaVersion,
    ...context
  } = result.data;
  return context;
}

export function parseGlitterGraphBundle(
  raw: GlitterGraphRawBundle,
): GlitterGraphBundle {
  const peopleDocument = PeopleDocumentSchema.parse(raw.peopleDocument);
  const relationshipsDocument = RelationshipsDocumentSchema.parse(
    raw.relationshipsDocument,
  );
  const people = peopleDocument.people;
  const relationshipEvents = relationshipsDocument.events;
  assertKnownRelationshipPeople(people, relationshipEvents);

  const peopleByAlias = buildAliasIndex(people);
  const getPerson = (value: string): Person | undefined =>
    peopleByAlias.get(normalizeAlias(value));
  const currentRelationships = relationshipEvents.filter(
    (event) => event.status === "current",
  );
  const getRelationshipHistory = (
    firstPersonId: string,
    secondPersonId: string,
  ): RelationshipEvent[] =>
    relationshipEvents.filter(
      (event) =>
        (event.sourceId === firstPersonId &&
          event.targetId === secondPersonId) ||
        (event.sourceId === secondPersonId && event.targetId === firstPersonId),
    );

  return {
    peopleDocument,
    relationshipsDocument,
    people,
    relationshipEvents,
    currentRelationships,
    getPerson,
    getRelationshipHistory,
    relationshipContextText: () =>
      formatCurrentRelationships(currentRelationships, getPerson),
  };
}

export function parseGlitterContextBundle(
  rawBundle: GlitterContextRawBundle,
): GlitterContextBundle {
  const graph = parseGlitterGraphBundle({
    peopleDocument: rawBundle.peopleDocument,
    relationshipsDocument: rawBundle.relationshipsDocument,
  });
  const loreDocument = LoreDocumentSchema.parse(rawBundle.loreDocument);
  const generationStateDocument = GenerationStateDocumentSchema.parse(
    rawBundle.generationStateDocument,
  );
  const styleCards = StyleCardsDocumentSchema.parse(rawBundle.styleCards);
  assertKnownContextReferences({
    people: graph.people,
    styleCards,
    generationState: generationStateDocument,
  });

  const createBoundResolver = (): FriendContextResolver =>
    createResolver({
      peopleDocument: graph.peopleDocument,
      relationshipsDocument: graph.relationshipsDocument,
      loreDocument,
    });
  const defaultResolver = createBoundResolver();
  const getStyleCard = (value: string): StyleCard | undefined => {
    const person = graph.getPerson(value);
    return person === undefined ? undefined : styleCards[person.id];
  };
  const getStylePromptContext = (
    value: string,
  ): StylePromptContext | undefined => {
    const styleCard = getStyleCard(value);
    return styleCard === undefined
      ? undefined
      : styleCardToPromptContext(styleCard);
  };

  return {
    ...graph,
    loreDocument,
    generationStateDocument,
    generationState: generationStateDocument.people,
    friendGroupHistory: loreDocument.historyMarkdown,
    styleCards: { ...styleCards },
    createFriendContextResolver: createBoundResolver,
    resolvePersonReference: (reference) =>
      defaultResolver.resolvePersonReference(reference),
    getFriendContext: (input) => defaultResolver.getFriendContext(input),
    getStyleCard,
    getStylePromptContext,
    listStyleCardNames: () => Object.keys(styleCards).toSorted(),
  };
}

export async function loadGlitterGraphFromDir(
  dirPath: string,
): Promise<GlitterGraphBundle> {
  return parseGlitterGraphBundle(await readDirGraphFiles(dirPath));
}

export async function loadGlitterContextFromDir(
  dirPath: string,
): Promise<GlitterContextBundle> {
  return parseGlitterContextBundle(await readDirBundleFiles(dirPath));
}

export function resolveGlitterContextS3ConfigFromEnv(
  env: Record<string, string | undefined> = Bun.env,
): GlitterContextS3Config {
  return resolveEnvS3Config(env, {
    endpoint: GLITTER_CONTEXT_DEFAULT_ENDPOINT,
    bucket: GLITTER_CONTEXT_DEFAULT_BUCKET,
    prefix: GLITTER_CONTEXT_DEFAULT_PREFIX,
    region: GLITTER_CONTEXT_DEFAULT_REGION,
  });
}

export function createSignedGlitterContextStore(
  config: GlitterContextS3Config,
): GlitterContextObjectStore {
  return createSignedStore(config, GLITTER_CONTEXT_DEFAULT_REGION);
}

export async function loadGlitterGraphFromStore(options: {
  store: GlitterContextObjectStore;
  prefix?: string | undefined;
}): Promise<LoadedGlitterGraph> {
  const { manifest, peopleDocument, relationshipsDocument } =
    await readManifestAndGraphFiles(
      options.store,
      options.prefix ?? GLITTER_CONTEXT_DEFAULT_PREFIX,
    );
  return {
    ...parseGlitterGraphBundle({ peopleDocument, relationshipsDocument }),
    manifest,
  };
}

export async function loadGlitterGraphFromS3(
  options: GlitterContextS3Config,
): Promise<LoadedGlitterGraph> {
  return await loadGlitterGraphFromStore({
    store: createSignedStore(options, GLITTER_CONTEXT_DEFAULT_REGION),
    prefix: options.prefix,
  });
}

export async function loadGlitterContextFromStore(options: {
  store: GlitterContextObjectStore;
  prefix?: string | undefined;
}): Promise<LoadedGlitterContext> {
  const { manifest, ...rawBundle } = await readManifestAndBundleFiles(
    options.store,
    options.prefix ?? GLITTER_CONTEXT_DEFAULT_PREFIX,
  );
  return { ...parseGlitterContextBundle(rawBundle), manifest };
}

export async function loadGlitterContextFromS3(
  options: GlitterContextS3Config,
): Promise<LoadedGlitterContext> {
  return await loadGlitterContextFromStore({
    store: createSignedStore(options, GLITTER_CONTEXT_DEFAULT_REGION),
    prefix: options.prefix,
  });
}

export function buildGlitterContextSerializedFiles(
  rawBundle: GlitterContextRawBundle,
): Map<string, Uint8Array> {
  const validated = parseGlitterContextBundle(rawBundle);
  const files = new Map<string, Uint8Array>([
    [
      "generation-state.json",
      serializeJsonBytes(validated.generationStateDocument),
    ],
    ["lore.json", serializeJsonBytes(validated.loreDocument)],
    ["people.json", serializeJsonBytes(validated.peopleDocument)],
    ["relationships.json", serializeJsonBytes(validated.relationshipsDocument)],
  ]);
  for (const personId of validated.listStyleCardNames()) {
    const card = validated.styleCards[personId];
    if (card !== undefined) {
      files.set(`style-cards/${personId}_style.json`, serializeJsonBytes(card));
    }
  }
  return files;
}

export async function publishGlitterContextToStore(options: {
  store: GlitterContextObjectStore;
  bundle: GlitterContextRawBundle;
  version: string;
  uploadedAt: string;
  source: string;
  currentPrefix?: string | undefined;
  snapshotsPrefix?: string | undefined;
}): Promise<PublishGlitterContextResult> {
  return await writeVerifiedBundleToStore({
    store: options.store,
    files: buildGlitterContextSerializedFiles(options.bundle),
    version: options.version,
    uploadedAt: options.uploadedAt,
    source: options.source,
    currentPrefix: options.currentPrefix ?? GLITTER_CONTEXT_DEFAULT_PREFIX,
    snapshotsPrefix:
      options.snapshotsPrefix ?? GLITTER_CONTEXT_SNAPSHOTS_PREFIX,
  });
}

export async function publishGlitterContextToS3(
  options: GlitterContextS3Config & {
    bundle: GlitterContextRawBundle;
    version: string;
    uploadedAt: string;
    source: string;
    snapshotsPrefix?: string | undefined;
  },
): Promise<PublishGlitterContextResult> {
  return await publishGlitterContextToStore({
    store: createSignedStore(options, GLITTER_CONTEXT_DEFAULT_REGION),
    bundle: options.bundle,
    version: options.version,
    uploadedAt: options.uploadedAt,
    source: options.source,
    currentPrefix: options.prefix,
    snapshotsPrefix: options.snapshotsPrefix,
  });
}
