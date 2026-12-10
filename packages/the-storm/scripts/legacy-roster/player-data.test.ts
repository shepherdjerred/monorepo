import { gzipSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { describe, expect, it } from "vitest";
import { parsePlayerFile, playerFileId } from "./player-data.ts";

const UUID = "455dad50-64e1-45ce-a45e-550b90c1d7b0";

/** The signed `[high, low]` 32-bit halves prismarine-nbt uses for a long. */
function halves(value: bigint): [number, number] {
  const unsigned = BigInt.asUintN(64, value);
  return [
    Number(BigInt.asIntN(32, unsigned >> 32n)),
    Number(BigInt.asIntN(32, unsigned)),
  ];
}

function playerFile(uuid: string, bukkit: boolean): Uint8Array {
  const hex = BigInt(`0x${uuid.replaceAll("-", "")}`);
  const value: nbt.Compound["value"] = {
    UUIDMost: { type: "long", value: halves(BigInt.asIntN(64, hex >> 64n)) },
    UUIDLeast: { type: "long", value: halves(BigInt.asIntN(64, hex)) },
  };
  if (bukkit) {
    value["bukkit"] = {
      type: "compound",
      value: {
        lastKnownName: { type: "string", value: "RiotShielder" },
        firstPlayed: { type: "long", value: halves(1_420_070_400_000n) },
      },
    };
  }
  return gzipSync(nbt.writeUncompressed({ type: "compound", name: "", value }));
}

describe("parsePlayerFile", () => {
  it("reads the account, last known name and first join of a Bukkit save", () => {
    expect(
      parsePlayerFile(`world/playerdata/${UUID}.dat`, playerFile(UUID, true)),
    ).toEqual({
      uuid: UUID,
      name: "RiotShielder",
      firstPlayed: new Date("2015-01-01T00:00:00Z"),
    });
  });

  it("leaves the name empty for a vanilla save", () => {
    expect(
      parsePlayerFile(`world/playerdata/${UUID}.dat`, playerFile(UUID, false))
        .name,
    ).toBe(undefined);
  });

  it("rejects a file whose stored account differs from its name", () => {
    const other = "00000000-0000-4000-8000-000000000001";
    expect(() =>
      parsePlayerFile(`world/playerdata/${other}.dat`, playerFile(UUID, true)),
    ).toThrow(`stores account ${UUID}`);
  });

  it("only treats playerdata/<uuid>.dat members as player files", () => {
    expect(playerFileId(`world/playerdata/${UUID}.dat`)).toBe(UUID);
    expect(playerFileId(`world/stats/${UUID}.json`)).toBe(undefined);
    expect(playerFileId("world/playerdata/RiotShielder.dat")).toBe(undefined);
  });
});
