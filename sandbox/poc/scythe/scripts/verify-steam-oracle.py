#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "dnfile>=0.15.0",
#   "dncil>=1.0.2",
# ]
# ///
"""Read-only Steam Scythe Digital Edition rules & data oracle.

Inspects Assembly-CSharp.dll in the local Steam install to extract exact
base-game board, faction, player mat, encounter, objective, factory, and
structure bonus definitions, plus key edge-case rules.
"""

from __future__ import annotations

import argparse
import json
import struct
from pathlib import Path
from typing import Any

import dnfile
from dncil.cil.body.reader import read_method_body_from_bytes
from dncil.clr.token import StringToken, Token

DEFAULT_DLL = (
    Path.home()
    / "Library/Application Support/Steam/steamapps/common/Scythe Digital Edition/Scythe.app/Contents/Resources/Data/Managed/Assembly-CSharp.dll"
)


def decode_constant(c: Any) -> int:
    val = c.Value
    if hasattr(val, "value") and isinstance(val.value, (bytes, bytearray)):
        raw = bytes(val.value)
    else:
        raw = bytes(val)
        if len(raw) == 5 and raw[0] == 4:
            raw = raw[1:]
    return int.from_bytes(raw[:4], "little", signed=True)


def load_enums(pe: dnfile.dnPE) -> dict[str, dict[int, str]]:
    enums: dict[str, dict[int, str]] = {}
    const_map: dict[int, int] = {}
    for c in pe.net.mdtables.Constant.rows:
        if c.Parent.table is not None and c.Parent.table.name == "Field":
            const_map[c.Parent.row_index] = decode_constant(c)

    for t in pe.net.mdtables.TypeDef.rows:
        ns = str(t.TypeNamespace or "")
        name = str(t.TypeName or "")
        if not ns.startswith("Scythe.GameLogic"):
            continue
        if not t.Extends or str(getattr(t.Extends.row, "TypeName", getattr(t.Extends.row, "Name", ""))) != "Enum":
            continue
        mapping: dict[int, str] = {}
        for fref in t.FieldList:
            f = fref.row
            if str(f.Name) == "value__":
                continue
            if fref.row_index in const_map:
                mapping[const_map[fref.row_index]] = str(f.Name)
        enums[name] = mapping
    return enums


def build_method_owner_map(pe: dnfile.dnPE) -> dict[int, str]:
    owners: dict[int, str] = {}
    for t in pe.net.mdtables.TypeDef.rows:
        for mref in t.MethodList:
            owners[mref.row_index] = str(t.TypeName)
    return owners


def read_field_init_bytes(pe: dnfile.dnPE, field_row_index: int, byte_len: int) -> bytes:
    for rva_row in pe.net.mdtables.FieldRva.rows:
        if rva_row.Field.row_index == field_row_index:
            off = pe.get_offset_from_rva(rva_row.Rva)
            return bytes(pe.__data__[off : off + byte_len])
    return b""


def find_method(pe: dnfile.dnPE, type_name: str, method_name: str, min_insns: int = 0) -> Any:
    for t in pe.net.mdtables.TypeDef.rows:
        if str(t.TypeName) == type_name and str(t.TypeNamespace or "").startswith("Scythe.GameLogic"):
            for mref in t.MethodList:
                m = mref.row
                if str(m.Name) == method_name and m.Rva:
                    body = read_method_body_from_bytes(pe.__data__[pe.get_offset_from_rva(m.Rva) :])
                    if len(body.instructions) >= min_insns:
                        return body
    raise KeyError(f"Method not found: {type_name}.{method_name}")


def fmt_token(pe: dnfile.dnPE, owners: dict[int, str], op: Any) -> str:
    if isinstance(op, StringToken):
        us = pe.net.user_strings.get(op.rid)
        return repr(us.value) if us else f"US#{op.rid}"
    if isinstance(op, Token):
        tbl, rid = op.table, op.rid
        if tbl == 0x06:
            return f"M:{owners.get(rid, '?')}.{pe.net.mdtables.MethodDef.rows[rid - 1].Name}"
        if tbl == 0x0A:
            r = pe.net.mdtables.MemberRef.rows[rid - 1]
            c = getattr(r.Class.row, "TypeName", getattr(r.Class.row, "Name", "?"))
            return f"R:{c}.{r.Name}"
        if tbl == 0x04:
            return f"F:{pe.net.mdtables.Field.rows[rid - 1].Name}#{rid}"
        if tbl == 0x02:
            return f"T:{pe.net.mdtables.TypeDef.rows[rid - 1].TypeName}"
    return str(op)


def extract_board(pe: dnfile.dnPE) -> list[dict[str, Any]]:
    body = find_method(pe, "GameBoard", ".cctor")
    rows: list[str] = []
    for insn in body.instructions:
        if str(insn.opcode) == "ldstr" and isinstance(insn.operand, StringToken):
            us = pe.net.user_strings.get(insn.operand.rid)
            if us:
                rows.append(us.value)

    edge_bits = {1: "NW", 2: "W", 4: "SW", 8: "NE", 16: "E", 32: "SE"}
    hexes: list[dict[str, Any]] = []
    for y, row_str in enumerate(rows):
        tokens = row_str.split()
        assert len(tokens) == 8, f"Row {y} expected 8 cells, got {len(tokens)}: {tokens}"
        for x, tok in enumerate(tokens):
            river_mask = 0
            s = tok
            if s[0].isdigit():
                river_mask |= int(s[0])
                s = s[1:]
            kind = s[0]
            if kind == ".":
                continue
            has_tunnel = len(s) > 1 and s[1] == "t"
            has_encounter = len(s) > 1 and s[1] == "e"
            if s[-1].isdigit():
                river_mask |= int(s[-1]) << 3
            rivers = [name for bit, name in edge_bits.items() if river_mask & bit]
            terrain_map = {
                "M": "mountain",
                "F": "farm",
                "W": "forest",
                "O": "tundra",
                "V": "village",
                "L": "lake",
                "X": "factory",
                "B": "home",
            }
            base_map = {
                "p": "polania",
                "s": "saxony",
                "c": "crimea",
                "r": "rusviet",
                "n": "nordic",
                "b": "albion_inactive",
                "d": "togawa_inactive",
            }
            hexes.append(
                {
                    "id": f"hex_{x}_{y}",
                    "x": x,
                    "y": y,
                    "terrain": terrain_map[kind],
                    "homeFaction": base_map[s[1]] if kind == "B" else None,
                    "isTunnel": has_tunnel,
                    "startsWithEncounter": has_encounter,
                    "rivers": rivers,
                    "raw": tok,
                }
            )
    return hexes


def extract_factions(pe: dnfile.dnPE, enums: dict[str, dict[int, str]]) -> list[dict[str, Any]]:
    body = find_method(pe, "MatFaction", "SetFaction")
    insns = body.instructions
    # Map switch branches to SetStartingParameters calls
    factions = []
    stack_ints: list[int] = []
    perks_enum = enums["AbilityPerk"]
    faction_enum = enums["Faction"]
    for i, insn in enumerate(insns):
        op = str(insn.opcode)
        if op.startswith("ldc.i4"):
            if op == "ldc.i4.m1":
                stack_ints.append(-1)
            elif op.startswith("ldc.i4.") and op[-1].isdigit():
                stack_ints.append(int(op[-1]))
            else:
                stack_ints.append(int(insn.operand))
        elif op == "ldtoken" and isinstance(insn.operand, Token) and insn.operand.table == 0x04:
            raw = read_field_init_bytes(pe, insn.operand.rid, 16)
            arr = list(struct.unpack("<4i", raw))
            # Preceding stack_ints has [factionId, factionPerkId, 4]
            f_id = stack_ints[-3]
            f_perk = stack_ints[-2]
            f_name = faction_enum.get(f_id, str(f_id))
            if f_name in ("Polania", "Saxony", "Crimea", "Rusviet", "Nordic"):
                factions.append(
                    {
                        "faction": f_name,
                        "factionAbility": perks_enum.get(f_perk, str(f_perk)),
                        "mechAbilities": [perks_enum.get(a, str(a)) for a in arr],
                    }
                )
            stack_ints.clear()
        elif op == "ret":
            stack_ints.clear()
    return factions


def extract_switch_sections(
    pe: dnfile.dnPE,
    owners: dict[int, str],
    body: Any,
    case_offset_base: int = 1,
) -> dict[int, list[str]]:
    insns = body.instructions
    switch_insn = next(i for i in insns if str(i.opcode) == "switch")
    targets = list(switch_insn.operand)
    # Build offset -> index
    by_off = {insn.offset: idx for idx, insn in enumerate(insns)}
    # In dncil, switch targets are signed offsets relative to the instruction AFTER switch
    switch_idx = insns.index(switch_insn)
    next_off = insns[switch_idx + 1].offset
    # Check if targets are already absolute offsets in this dncil version
    # Note: in earlier output, switch [192, 381, ...] matched offset 0x00c0 (192)!
    resolved_targets = [t if t in by_off else next_off + t for t in targets]
    sorted_starts = sorted(set(resolved_targets))

    cases: dict[int, list[str]] = {}
    for case_idx, start_off in enumerate(resolved_targets):
        pos = sorted_starts.index(start_off)
        end_off = sorted_starts[pos + 1] if pos + 1 < len(sorted_starts) else insns[-1].offset + 1
        ops: list[str] = []
        for insn in insns[by_off[start_off] :]:
            if insn.offset >= end_off:
                break
            op = str(insn.opcode)
            if op.startswith("ldc.i4") or op in ("newobj", "newarr", "call", "callvirt", "ldfld", "stfld"):
                arg = fmt_token(pe, owners, insn.operand) if insn.operand is not None else ""
                ops.append(f"{op} {arg}".strip())
        cases[case_idx + case_offset_base] = ops
    return cases


def extract_player_mats(pe: dnfile.dnPE, owners: dict[int, str], enums: dict[str, dict[int, str]]) -> dict[str, Any]:
    ctor_body = find_method(pe, "MatPlayer", ".ctor", min_insns=100)
    ctor_cases = extract_switch_sections(pe, owners, ctor_body, case_offset_base=0)

    sec_body = find_method(pe, "MatPlayerSection", ".ctor", min_insns=500)
    # Outer switch on matType (0..4 are Industrial, Engineering, Patriotic, Mechanical, Agricultural)
    mat_names = {0: "Industrial", 1: "Engineering", 2: "Patriotic", 3: "Mechanical", 4: "Agricultural"}
    top_enum = enums["TopActionType"]
    down_enum = enums["DownActionType"]

    insns = sec_body.instructions
    by_off = {insn.offset: idx for idx, insn in enumerate(insns)}
    outer_switch = next(i for i in insns if str(i.opcode) == "switch")
    outer_targets = list(outer_switch.operand)

    mats: dict[str, Any] = {}
    for mat_id, mat_name in mat_names.items():
        # Extract starting params from MatPlayer..ctor case
        c_ops = ctor_cases[mat_id]
        ints = [
            -1 if o == "ldc.i4.m1" else int(o.split(".")[-1]) if o.startswith("ldc.i4.") else int(o.split()[-1])
            for o in c_ops
            if o.startswith("ldc.i4")
        ]
        # SetStartingParameters(startingObjectiveCards, startingPopularity, startingCoins, startingOrderNumber)
        mat_start = {
            "startingObjectives": ints[0],
            "startingPopularity": ints[1],
            "startingCoins": ints[2],
            "orderNumber": ints[3],
        }
        # Inner switch at outer_targets[mat_id]
        idx = by_off[outer_targets[mat_id]]
        inner_switch = next(i for i in insns[idx:] if str(i.opcode) == "switch")
        sections = []
        for sec_idx, sec_off in enumerate(inner_switch.operand):
            sec_insns = []
            for k in insns[by_off[sec_off] :]:
                sec_insns.append(k)
                if str(k.opcode) == "ret":
                    break
            # Find ldc.i4 before TopAction..ctor and DownAction..ctor
            vals: list[int] = []
            top_type = None
            down_args: list[int] = []
            for k in sec_insns:
                op = str(k.opcode)
                if op.startswith("ldc.i4"):
                    if op == "ldc.i4.m1":
                        vals.append(-1)
                    elif op.startswith("ldc.i4.") and op[-1].isdigit():
                        vals.append(int(op[-1]))
                    else:
                        vals.append(int(k.operand))
                elif op == "newobj" and "Method:.ctor" in fmt_token(pe, owners, k.operand) or (
                    op == "newobj" and ".ctor" in fmt_token(pe, owners, k.operand)
                ):
                    if top_type is None:
                        top_type = top_enum.get(vals[-1], str(vals[-1]))
                        vals.clear()
                    else:
                        down_args = list(vals)
                        vals.clear()
            sections.append(
                {
                    "sectionIndex": sec_idx,
                    "topAction": top_type,
                    "bottomAction": down_enum.get(down_args[0], str(down_args[0])),
                    "baseCost": down_args[1],
                    "minCost": down_args[1] - down_args[2],
                    "maxUpgrades": down_args[2],
                    "coinReward": down_args[3],
                }
            )
        mats[mat_name] = {**mat_start, "sections": sections}
    return mats


def summarize_cards(
    pe: dnfile.dnPE,
    owners: dict[int, str],
    cls: str,
    method: str,
    count: int,
) -> dict[int, list[str]]:
    body = find_method(pe, cls, method, min_insns=100)
    cases = extract_switch_sections(pe, owners, body, case_offset_base=1)
    return {k: cases[k] for k in range(1, count + 1) if k in cases}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dll", type=Path, default=DEFAULT_DLL)
    parser.add_argument("--dump-cards", action="store_true", help="Print decoded IL op summary for all base cards")
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args()

    dll_path: Path = args.dll.expanduser().resolve()
    if not dll_path.exists():
        raise FileNotFoundError(f"Steam Assembly-CSharp.dll not found at {dll_path}")

    pe = dnfile.dnPE(str(dll_path))
    enums = load_enums(pe)
    owners = build_method_owner_map(pe)

    board = extract_board(pe)
    factions = extract_factions(pe, enums)
    player_mats = extract_player_mats(pe, owners, enums)
    encounters = summarize_cards(pe, owners, "EncounterCard", "SetSections", 28)
    factory_cards = summarize_cards(pe, owners, "FactoryCard", "SetActions", 18)
    objectives = summarize_cards(pe, owners, "ObjectiveCard", "CheckCondition", 23)

    base_hexes = [h for h in board if h["homeFaction"] not in ("albion_inactive", "togawa_inactive")]
    tunnels = [h for h in base_hexes if h["isTunnel"]]
    enc_hexes = [h for h in base_hexes if h["startsWithEncounter"]]
    lakes = [h for h in base_hexes if h["terrain"] == "lake"]
    factory_hexes = [h for h in base_hexes if h["terrain"] == "factory"]

    assert len(board) == 54, f"Expected 54 map cells (52 base + 2 IFA inactive bases), got {len(board)}"
    assert len(base_hexes) == 52, f"Expected 52 base hexes, got {len(base_hexes)}"
    assert len(tunnels) == 6, f"Expected 6 tunnels, got {len(tunnels)}"
    assert len(enc_hexes) == 11, f"Expected 11 initial encounter hexes, got {len(enc_hexes)}"
    assert len(lakes) == 7, f"Expected 7 lakes, got {len(lakes)}"
    assert len(factory_hexes) == 1, f"Expected 1 factory, got {len(factory_hexes)}"
    assert len(factions) == 5, f"Expected 5 base factions, got {len(factions)}"
    assert len(player_mats) == 5, f"Expected 5 base player mats, got {len(player_mats)}"
    assert len(encounters) == 28, f"Expected 28 base encounters, got {len(encounters)}"
    assert len(factory_cards) == 18, f"Expected 18 factory cards, got {len(factory_cards)}"
    assert len(objectives) == 23, f"Expected 23 base objectives, got {len(objectives)}"

    report = {
        "counts": {
            "totalMapHexesIncludingInactiveBases": len(board),
            "baseActiveHexes": len(base_hexes),
            "tunnels": len(tunnels),
            "initialEncounters": len(enc_hexes),
            "lakes": len(lakes),
            "factions": len(factions),
            "playerMats": len(player_mats),
            "encounters": len(encounters),
            "factoryCards": len(factory_cards),
            "objectives": len(objectives),
        },
        "board": board,
        "factions": factions,
        "playerMats": player_mats,
        "encounters": encounters if args.dump_cards else None,
        "factoryCards": factory_cards if args.dump_cards else None,
        "objectives": objectives if args.dump_cards else None,
    }
    if args.json_out:
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"counts": report["counts"], "factions": factions, "playerMats": player_mats}, indent=2))
    if args.dump_cards:
        print("=== ENCOUNTERS (28) ===")
        for cid, ops in encounters.items():
            print(f"Encounter #{cid}:", " | ".join(ops))
        print("=== FACTORY (18) ===")
        for cid, ops in factory_cards.items():
            print(f"Factory #{cid}:", " | ".join(ops))
        print("=== OBJECTIVES (23) ===")
        for cid, ops in objectives.items():
            print(f"Objective #{cid}:", " | ".join(ops))


if __name__ == "__main__":
    main()