import type {
  GenerationStateDocument,
  Person,
  RelationshipEvent,
  StyleCardsDocument,
} from "./schema.ts";

export function normalizeAlias(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function buildAliasIndex(
  people: readonly Person[],
): Map<string, Person> {
  const index = new Map<string, Person>();
  for (const person of people) {
    for (const alias of [person.id, person.displayName, ...person.aliases]) {
      index.set(normalizeAlias(alias), person);
    }
  }
  return index;
}

export function assertKnownRelationshipPeople(
  people: readonly Person[],
  events: readonly RelationshipEvent[],
): void {
  const knownPeople = new Set(people.map((person) => person.id));
  for (const event of events) {
    if (!knownPeople.has(event.sourceId) || !knownPeople.has(event.targetId)) {
      throw new Error(`relationship ${event.id} references an unknown person`);
    }
  }
}

export function assertKnownContextReferences(input: {
  people: readonly Person[];
  styleCards: StyleCardsDocument;
  generationState: GenerationStateDocument;
}): void {
  const knownPeople = new Set(input.people.map((person) => person.id));
  for (const personId of Object.keys(input.styleCards)) {
    if (!knownPeople.has(personId)) {
      throw new Error(`style card references an unknown person: ${personId}`);
    }
  }
  for (const state of input.generationState.people) {
    if (!knownPeople.has(state.personId)) {
      throw new Error(
        `generation state references an unknown person: ${state.personId}`,
      );
    }
  }
}

export function formatCurrentRelationships(
  events: readonly RelationshipEvent[],
  getPerson: (id: string) => Person | undefined,
): string {
  return events
    .map((event) => {
      const source = getPerson(event.sourceId);
      const target = getPerson(event.targetId);
      if (source === undefined || target === undefined) {
        throw new Error(
          `relationship ${event.id} references an unknown person`,
        );
      }
      const direction = event.direction === "undirected" ? " ↔ " : " → ";
      const label = event.label.length === 0 ? "" : ` (${event.label})`;
      return `${source.displayName}${direction}${target.displayName}${label}`;
    })
    .join("\n");
}
