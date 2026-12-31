import { describe, expect, test } from "vitest";
import {
  collapsedServers,
  MENU_SERVERS,
  mergeServers,
} from "#src/lib/server/my-servers.ts";

const RIFT = { id: "1337623164146155593", name: "Rift Study Group" };
const SCRIMS = { id: "1102222222222222222", name: "Midnight Scrims" };
const NONE = { shared: [], manageable: [], halls: [], duels: [], dares: [] };

describe("mergeServers", () => {
  test("nobody's servers are an empty list", () => {
    expect(mergeServers(NONE)).toEqual([]);
  });

  test("lists each server once, by name", () => {
    expect(
      mergeServers({
        ...NONE,
        shared: [RIFT, SCRIMS],
        manageable: [RIFT],
      }).map((server) => server.name),
    ).toEqual(["Midnight Scrims", "Rift Study Group"]);
  });

  test("a member who can only read a server gets no links", () => {
    expect(mergeServers({ ...NONE, shared: [RIFT] })[0]?.links).toEqual([]);
  });

  test("each link appears only for the server its check answered for", () => {
    const [scrims, rift] = mergeServers({
      shared: [RIFT, SCRIMS],
      manageable: [RIFT],
      halls: [SCRIMS],
      duels: [RIFT],
      dares: [RIFT],
    });
    expect(rift?.links).toEqual([
      { label: "Manage server", to: `/g/${RIFT.id}` },
      { label: "Duels", to: `/duels/${RIFT.id}` },
      { label: "Dares", to: `/dares?server=${RIFT.id}` },
    ]);
    expect(scrims?.links).toEqual([
      { label: "Hall of Fame", to: `/halls/${SCRIMS.id}` },
    ]);
  });

  test("a server with no community page is still listed for its links", () => {
    expect(
      mergeServers({ ...NONE, manageable: [RIFT], halls: [SCRIMS] }),
    ).toHaveLength(2);
  });
});

describe("collapsedServers", () => {
  const many = mergeServers({
    ...NONE,
    shared: Array.from({ length: 30 }, (_, index) => ({
      id: `11022222222222222${(index + 10).toString()}`,
      name: `Server ${(index + 10).toString()}`,
    })),
  });

  const closed = { limit: MENU_SERVERS, currentId: undefined };

  test("a short list is shown whole", () => {
    expect(collapsedServers(many.slice(0, 9), closed)).toHaveLength(9);
  });

  test("a long list opens on eight", () => {
    expect(collapsedServers(many, closed)).toHaveLength(8);
  });

  test("the open server is always among them", () => {
    const last = many.at(-1);
    expect(
      collapsedServers(many, { ...closed, currentId: last?.id }),
    ).toContain(last);
  });
});
