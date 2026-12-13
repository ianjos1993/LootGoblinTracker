#!/usr/bin/env python3
"""
Read-only bridge between the Node.js tracker server and vendor/save-garage.
Accepts a path to a temporary copy of a GTA VI save blob (ASAV container or
plaintext JSAV JSON) and outputs structured progress JSON on stdout.

Never modifies any input files.
"""

import argparse
import csv
import json
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SAVE_GARAGE_ENGINE = REPO_ROOT / "vendor" / "save-garage" / "engine"
# The portable installer places Save Garage's Python package under server/engine.
if not SAVE_GARAGE_ENGINE.is_dir():
    SAVE_GARAGE_ENGINE = Path(__file__).resolve().parent / "engine"
if str(SAVE_GARAGE_ENGINE) not in sys.path:
    sys.path.insert(0, str(SAVE_GARAGE_ENGINE))

import xboxsave  # noqa: E402


def norm_hash(val):
    if isinstance(val, int):
        return f"{val & 0xFFFFFFFF:08x}"
    if isinstance(val, str):
        s = val.strip().lower()
        if s.startswith("0x"):
            s = s[2:]
        if s and len(s) <= 8:
            try:
                int(s, 16)
                return s.zfill(8)
            except ValueError:
                return None
    return None


def standout_presets():
    """Join compendium and garage preset IDs. A base model never proves a variant."""
    import standout

    presets = {}
    aliases = {}
    table = REPO_ROOT / "vendor/gta6-native-db/names/vehicle_presets.tsv"
    if not table.is_file():
        table = REPO_ROOT / "vendor/gta6-native-db/names/vehicles.tsv"
    rows = []
    if table.is_file():
        with table.open(encoding="utf-8-sig") as src:
            rows = list(csv.DictReader(src, delimiter="\t"))
    plain = {}
    for row in rows:
        if "name" in row and "joaat" in row:
            plain[row["name"]] = norm_hash(row["joaat"])
    for row in rows:
        if "name" not in row or "joaat" not in row or "display" not in row:
            continue
        key = plain.get(row["name"].removeprefix("vehiclepreset_"))
        if key and row["display"]:
            presets[key] = row["display"]
            aliases[norm_hash(row["joaat"])] = key
    for (_, preset), recipe in {**standout.RECIPES, **standout.GAME, **standout.CALLED}.items():
        key = norm_hash(preset)
        presets.setdefault(key, recipe["name"].replace(chr(0xfffd), "'"))
        aliases[key] = key
    # Current Save Garage stores its game configuration presets in garagevariants.
    for (_, preset), recipe in {**standout.CONFIG_LOOKS, **standout.MISSION}.items():
        key = norm_hash(preset)
        presets.setdefault(key, recipe["name"].replace(chr(0xfffd), "'"))
        aliases[key] = key

    # The native database spells this same garage preset "reset1" instead of "preset1".
    if presets.get("d46930c2") == presets.get("f7f4b8ee") == "Independence Boomazoom":
        del presets["d46930c2"]
        aliases["d46930c2"] = aliases["044a4c13"] = "f7f4b8ee"
    return presets, aliases


def standout_catalog():
    presets, _ = standout_presets()

    def title(name):
        return " ".join(name.casefold().replace(chr(8217), "'").split())

    labels = {}
    for key, name in presets.items():
        labels.setdefault(title(name), []).append(key)
    # Explicit map titles only. A model or nearby location alone is ambiguous.
    map_titles = {
        "pfister growler (vanessa's)": "vanessa's growler",
        "invetero coquette classic (raul's)": "raul's coquette classic",
        "peacock sovereign (motorcycle)": "peacock sovereign",
        "tormentor street blazer (atv)": "tormentor street blazer",
        "karin cheshire rebel (barn find)": "cheshire rebel",
        "nagasaki hung carbos rs": "hung carbon rs",
        "benefactor nightlight schafer": "nightlight schafter",
        "squalo street art": "street art squalo",
        "imponte ruiner turbo": "turbo ruiner",
        "mer-can outlaw love buggy": "love buggy outlaw",
        "driveshaft legends: marshall": "driveshaft marshall",
        "annis elegy (drift)": "drifter elegy",
    }
    locations = {key: [] for key in presets}
    pois = REPO_ROOT / "vendor/gta6-weapons-data/extra_pois.json"
    for point in json.loads(pois.read_text(encoding="utf-8-sig")):
        if point.get("subcat") != "standouts":
            continue
        name = title(point["name"]).replace('"', '')
        name = map_titles.get(name, name)
        matches = [k for label, keys in labels.items() if name == label or name.endswith(" " + label) for k in keys]
        if len(matches) == 1:
            locations[matches[0]].append(point["id"])
    return [{"id": key, "label": name, "locations": locations[key]} for key, name in presets.items()]


def additional_collectibles():
    import collectibles2 as coll

    rows = []
    for group, keys in [("Scan targets", coll.SCAN146), ("Ocio doubloons", coll.DOUBLOONS_OCIO),
                        ("Unidentified reading material", coll.MAGAZINE_UNNAMED.values())]:
        for index, key in enumerate(keys, 1):
            label = "Underwater discovery" if key in coll.UNDERWATER_KNOWN else group
            rows.append({"id": norm_hash(key), "group": group, "label": f"{label} #{index}"})
    return rows


def extract_from_jsav_bytes(jsav_bytes):
    items = []
    unnamed = []
    _, preset_ids = standout_presets()
    found_presets = set()
    seen = set()
    gang_details = {}
    explored_regions = {"visited": [], "visitedCount": 0, "totalNamed": 52, "revealedCells": 0, "totalCells": 889}

    def add_item(raw_hash, category, name=None, extra=None):
        h = norm_hash(raw_hash)
        if category == "vehicles" and h in preset_ids:
            found_presets.add(preset_ids[h])
            return
        if not h or h in seen:
            return
        seen.add(h)
        entry = {
            "hash": h,
            "category": category,
        }
        if name:
            entry["name"] = name
        if extra:
            entry.update(extra)
        items.append(entry)

    # 1. Run save-garage checklist reader for overall completion summary
    checklist_summary = None
    try:
        import checklist

        cl = checklist.read(jsav_bytes)
        if isinstance(cl, dict):
            checklist_summary = {
                "overall": cl.get("overall"),
                "lines": [
                    {
                        "key": ln.get("key"),
                        "label": ln.get("label"),
                        "count": ln.get("value") if ln.get("of") else None,
                        "value": ln.get("value"),
                        "of": ln.get("of"),
                        "pct": ln.get("percent"),
                    }
                    for ln in cl.get("lines", [])
                    if isinstance(ln, dict)
                ],
            }
    except Exception:
        checklist_summary = None

    # Indexed JSAVs use hashed column names and typed arrays.
    if jsav_bytes.startswith(b"JSAV"):
        import collectibles2 as coll
        import featurelib as fl

        try:
            tables = coll._tables(fl.Save(jsav_bytes).text(coll.SEC))
            unnamed = sorted(norm_hash(k) for k in coll._unnamed_unique(tables))
            for name, table in tables.items():
                for key, positions in table["pos"].items():
                    if any(coll._entry(tables, name, i)[1] in (coll.DONE, coll.RETURNED) for i in positions):
                        add_item(key, "collectible")
        except (fl.FeatureError, KeyError, ValueError, IndexError):
            print("Collectible table unavailable", file=sys.stderr)

        try:
            import garage
            vehicles = garage._view(fl.Save(jsav_bytes).text(garage.SEC_INV))["vehicles"]
            for row in vehicles:
                preset = norm_hash(row["cols"][garage.V_PRESET])
                if preset in preset_ids:
                    found_presets.add(preset_ids[preset])
        except (fl.FeatureError, KeyError, ValueError, IndexError, TypeError):
            print("Garage inventory unavailable", file=sys.stderr)

    # 2. Direct JSON extraction for collectibles, robberies, gangs, and vehicles
    try:
        doc = json.loads(jsav_bytes.decode("utf-8", errors="replace"))
    except Exception:
        doc = None

    if isinstance(doc, dict):
        blocks = doc.get("CodeSaveBlocks", [])
        if isinstance(blocks, list):
            for blk in blocks:
                if not isinstance(blk, dict):
                    continue
                sec_name = norm_hash(blk.get("Name") or blk.get("name"))
                data = blk.get("Data") or blk.get("data")
                if not isinstance(data, dict):
                    continue

                # Section e4fcc5fa: UniqueCollectibles (bc515b02) & InfiniteCollectibles (a474d047)
                if sec_name == "e4fcc5fa" or "bc515b02" in data or "a474d047" in data:
                    for tbl_key in ("bc515b02", "0xbc515b02", "UniqueCollectibles", "a474d047", "0xa474d047", "InfiniteCollectibles"):
                        tbl = data.get(tbl_key)
                        if not isinstance(tbl, dict):
                            continue
                        keys = tbl.get("2c99b768") or tbl.get("0x2c99b768") or tbl.get("keys") or []
                        flags = tbl.get("cab27d5f") or tbl.get("0xcab27d5f") or tbl.get("stateFlags") or []
                        counts = tbl.get("69e24cfe") or tbl.get("0x69e24cfe") or tbl.get("foundCounts") or []
                        for idx, key_val in enumerate(keys):
                            st = flags[idx] if idx < len(flags) else 0
                            cnt = counts[idx] if idx < len(counts) else 0
                            if (isinstance(st, (int, float)) and st > 0) or (isinstance(cnt, (int, float)) and cnt > 0):
                                add_item(key_val, "collectible", extra={"stateFlags": st, "foundCount": cnt})

                # Section 940e954d: Discovery FlagState (robbery locations & gang operations)
                if sec_name == "940e954d" or "FlagState" in data:
                    flag_states = data.get("FlagState") or []
                    if isinstance(flag_states, list):
                        for rec in flag_states:
                            if not isinstance(rec, dict):
                                continue
                            sf = rec.get("StateFlags", 0)
                            if isinstance(sf, int) and (sf & 0x80):
                                add_item(rec.get("Name"), "discovery", extra={"stateFlags": sf})

                # Section dee848ca: Enterprises (gang operations cleared: Status & 0x800)
                if sec_name == "dee848ca":
                    ent_list = data.get("Data") or []
                    if isinstance(ent_list, list):
                        for rec in ent_list:
                            if not isinstance(rec, dict):
                                continue
                            st = rec.get("Status", 0)
                            if isinstance(st, int) and (st & 0x800):
                                add_item(rec.get("Id"), "gang_operation", extra={"status": st})

                # Section dbf71c51: DiscoverableMemoryData (DiscoverableType 3 = vehicles)
                if sec_name == "dbf71c51":
                    lists = data.get("DiscoverableMemoryData") or data.get("Discoverables") or data.get("Data") or []
                    if isinstance(lists, list):
                        for grp in lists:
                            if not isinstance(grp, dict):
                                continue
                            if grp.get("DiscoverableType") == 3:
                                hashes = grp.get("NameHashes") or []
                                flags = grp.get("Flags") or []
                                if isinstance(hashes, dict):
                                    hashes = hashes.get("$data") or []
                                if isinstance(flags, dict):
                                    flags = flags.get("$data") or []
                                if isinstance(hashes, list) and isinstance(flags, list):
                                    for vh, vf in zip(hashes, flags):
                                        if isinstance(vf, int) and vf & 1:
                                            add_item(vh, "vehicles", extra={"flags": vf})

    # 3. Also run save-garage's dedicated readers when available
    try:
        import gangs

        g_res = gangs.read(jsav_bytes)
        if isinstance(g_res, dict):
            locs = g_res.get("locations") or g_res.get("operations") or []
            for op in locs:
                if not isinstance(op, dict):
                    continue
                loc_id = norm_hash(op.get("id") or op.get("owner"))
                if not loc_id:
                    continue
                op_name = op.get("label") or op.get("mapName") or op.get("operation") or op.get("name")
                if op.get("cleared"):
                    add_item(loc_id, "gang_operation", name=op_name)
                raw_slots = op.get("items") or []
                clean_slots = [
                    {
                        "slot": sl.get("slot"),
                        "item": sl.get("item") or "Valuable",
                        "taken": bool(sl.get("taken")),
                    }
                    for sl in raw_slots
                    if isinstance(sl, dict) and (sl.get("item") or sl.get("taken"))
                ]
                gang_details[loc_id] = {
                    "id": loc_id,
                    "name": op_name,
                    "gang": op.get("gang"),
                    "state": op.get("state"),
                    "discovered": bool(op.get("discovered")),
                    "cleared": bool(op.get("cleared")),
                    "itemsFound": int(op.get("itemsFound") or 0),
                    "items": clean_slots,
                }
    except Exception:
        pass

    try:
        import robberies

        r_res = robberies.read(jsav_bytes)
        if isinstance(r_res, dict):
            for loc in r_res.get("locations", []):
                if isinstance(loc, dict) and loc.get("fullyHit"):
                    add_item(loc.get("id"), "robbery_location", name=loc.get("label"))
    except Exception:
        pass

    try:
        import fog

        f_res = fog.read(jsav_bytes)
        if isinstance(f_res, dict):
            visited_list = [
                {"slug": nr.get("key"), "name": nr.get("name")}
                for nr in (f_res.get("namedRegions") or [])
                if isinstance(nr, dict) and (nr.get("visited") or nr.get("revealed"))
            ]
            explored_regions = {
                "visited": visited_list,
                "visitedCount": int(f_res.get("visited") or sum(1 for nr in (f_res.get("namedRegions") or []) if isinstance(nr, dict) and nr.get("visited"))),
                "totalNamed": int(f_res.get("knownNamed") or 52),
                "revealedCells": int(f_res.get("regions") or 0),
                "totalCells": int(f_res.get("mapTotal") or 889),
            }
    except Exception:
        pass

    try:
        import featurelib as fl
        import savedit

        st_res = savedit.stunts(fl.Save(jsav_bytes).text(fl.STATS))
        if isinstance(st_res, dict):
            for grp in st_res.get("groups", []):
                for key_hex in (grp.get("doneKeys") or []):
                    add_item(key_hex, "stunts")
    except Exception:
        pass

    try:
        import activities

        a_res = activities.read(jsav_bytes)
        med = a_res.get("meditation") if isinstance(a_res, dict) else None
        if isinstance(med, dict):
            for sp in (med.get("spots") or []):
                if isinstance(sp, dict) and sp.get("done"):
                    add_item(sp.get("id"), "meditations", name=sp.get("label"))
    except Exception:
        pass

    extended_progress = {"challenges": None, "animals": [], "weapons": [], "vehicles": [], "sideMissions": []}
    try:
        import challenges

        ch_res = challenges.read(jsav_bytes)
        if isinstance(ch_res, dict):
            extended_progress["challenges"] = {
                "done": ch_res.get("done", 0),
                "of": ch_res.get("of", 80),
                "categories": [
                    {
                        "key": c.get("key"),
                        "label": c.get("label"),
                        "done": c.get("done", 0),
                        "of": c.get("of", 10),
                        "counter": c.get("counter"),
                        "challenges": c.get("challenges") or [],
                    }
                    for c in (ch_res.get("categories") or [])
                    if isinstance(c, dict)
                ],
            }
    except Exception:
        pass

    try:
        import weaponunlocks

        owned_kits = {norm_hash(h) for h in weaponunlocks.owned(weaponunlocks.fl.Save(jsav_bytes))}
    except Exception:
        owned_kits = set()
        extended_progress["inventoryUnavailable"] = True

    try:
        import compendium

        comp_res = compendium.read(jsav_bytes)
        if isinstance(comp_res, dict):
            for grp in comp_res.get("types") or []:
                if not isinstance(grp, dict):
                    continue
                gname = grp.get("group")
                if gname == "weapons":
                    for entry in grp.get("entries") or []:
                        if not isinstance(entry, dict) or not entry.get("id"):
                            continue
                        is_kit = str(entry.get("name") or "").lower().startswith("weaponkit_")
                        if (norm_hash(entry["id"]) in owned_kits if is_kit else entry.get("discovered")):
                            extended_progress[gname].append(entry["id"])
                elif gname in ("animals", "vehicles"):
                    extended_progress[gname] = [
                        e.get("id") for e in (grp.get("entries") or []) if isinstance(e, dict) and e.get("discovered") and e.get("id")
                    ]
                    if gname == "vehicles":
                        # Some display-name keys appear only in otherListed.
                        table = REPO_ROOT / "vendor/gta6-hash-database/data/save/vehicle_compendium.tsv"
                        with table.open(encoding="utf-8-sig") as src:
                            keys = {norm_hash(r["compendium_key"]) for r in csv.DictReader(src, delimiter="\t")}
                        for entry in grp.get("otherListed") or []:
                            key = norm_hash(entry.get("id"))
                            if key in preset_ids and (entry.get("flag") or 0) & 1:
                                found_presets.add(preset_ids[key])
                            elif key and key in keys and (entry.get("flag") or 0) & 1:
                                extended_progress[gname].append(key)
                        for key in extended_progress[gname]:
                            add_item(key, "vehicles")
    except Exception:
        if jsav_bytes.startswith(b"JSAV"):
            extended_progress["compendiumUnavailable"] = True

    try:
        import sidemissions

        sm_res = sidemissions.read(jsav_bytes)
        if isinstance(sm_res, dict):
            extended_progress["sideMissions"] = [
                {
                    "id": t.get("id"),
                    "title": t.get("title"),
                    "kind": t.get("kind"),
                    "chapter": t.get("chapter"),
                    "state": t.get("state"),
                }
                for t in (sm_res.get("tasks") or [])
                if isinstance(t, dict) and t.get("state") in ("done", "offered", "refused", "withdrawn")
            ]
    except Exception:
        pass

    extended_progress["standouts"] = sorted(found_presets)
    extended_progress["unnamedCollectibles"] = unnamed
    return items, checklist_summary, gang_details, explored_regions, extended_progress


def parse_save_file(file_path, keys_path=None):
    with Path(file_path).open("rb") as stream:
        raw = stream.read(xboxsave.MAX_FILE + 1)
    if len(raw) > xboxsave.MAX_FILE:
        raise ValueError("Save exceeds the supported size")

    # Plaintext JSAV JSON
    stripped = raw.lstrip()
    if stripped.startswith(b"{") or raw.startswith(b"JSAV"):
        items, checklist_summary, gang_details, explored_regions, extended_progress = extract_from_jsav_bytes(raw)
        return {
            "ok": True,
            "format": "jsav",
            "headerOnly": False,
            "header": None,
            "items": items,
            "checklist": checklist_summary,
            "gangDetails": gang_details,
            "exploredRegions": explored_regions,
            "extendedProgress": extended_progress,
        }

    # ASAV container
    if len(raw) >= 4 and raw[:4] == b"ASAV":
        hdr = xboxsave.parse_header(raw)
        header_info = {
            "platform": xboxsave.PLATFORMS.get(hdr.version, str(hdr.version)),
            "kind": hdr.kind,
            "slot": hdr.slot,
            "title": hdr.title,
            "percent": hdr.percent,
            "savedAt": hdr.time,
            "encrypted": bool(hdr.flags & xboxsave.ENCRYPTED),
        }

        if not header_info["encrypted"]:
            try:
                clear_len = hdr.clear - xboxsave.HDR
                decoded_len = hdr.decoded - xboxsave.HDR
                if not (0 < decoded_len <= xboxsave.MAX_JSAV and 0 < clear_len <= len(raw) - xboxsave.HDR):
                    raise ValueError("Invalid ASAV payload length")
                lz4_payload = raw[xboxsave.HDR : xboxsave.HDR + clear_len]
                jsav_bytes = xboxsave.lz4_decompress(lz4_payload, limit=decoded_len)
                items, checklist_summary, gang_details, explored_regions, extended_progress = extract_from_jsav_bytes(jsav_bytes)
                return {
                    "ok": True,
                    "format": "asav_unencrypted",
                    "headerOnly": False,
                    "header": header_info,
                    "items": items,
                    "checklist": checklist_summary,
                    "gangDetails": gang_details,
                    "exploredRegions": explored_regions,
                    "extendedProgress": extended_progress,
                }
            except Exception as exc:
                return {
                    "ok": True,
                    "format": "asav_unencrypted",
                    "headerOnly": True,
                    "header": header_info,
                    "items": [],
                    "checklist": None,
                    "gangDetails": {},
                    "exploredRegions": None,
                    "extendedProgress": None,
                    "note": f"ASAV header parsed; payload decode failed: {exc}",
                }

        # Encrypted ASAV: try keys if supplied
        effective_keys_path = keys_path or os.environ.get("GTA6_SAVE_KEYS")
        if not effective_keys_path and os.environ.get("LOCALAPPDATA"):
            for folder in ("LootGoblinTracker", "SaveGarage"):
                candidate = Path(os.environ["LOCALAPPDATA"]) / folder / "xbox" / "keys.json"
                if candidate.is_file():
                    effective_keys_path = candidate
                    break
        if effective_keys_path and Path(effective_keys_path).is_file():
            try:
                keys = xboxsave.parse_keys(Path(effective_keys_path).read_text(encoding="utf-8"))
                jsav_bytes, _ = xboxsave.decode(raw, keys)
                items, checklist_summary, gang_details, explored_regions, extended_progress = extract_from_jsav_bytes(jsav_bytes)
                return {
                    "ok": True,
                    "format": "asav_decrypted",
                    "headerOnly": False,
                    "header": header_info,
                    "items": items,
                    "checklist": checklist_summary,
                    "gangDetails": gang_details,
                    "exploredRegions": explored_regions,
                    "extendedProgress": extended_progress,
                }
            except Exception as exc:
                return {
                    "ok": True,
                    "format": "asav_encrypted",
                    "headerOnly": True,
                    "header": header_info,
                    "items": [],
                    "checklist": None,
                    "gangDetails": {},
                    "exploredRegions": None,
                    "extendedProgress": None,
                    "importStatus": "decode_error",
                    "note": "Could not read the encrypted story save.",
                }

        return {
            "ok": True,
            "format": "asav_encrypted",
            "headerOnly": True,
            "header": header_info,
            "items": [],
            "checklist": None,
            "gangDetails": {},
            "exploredRegions": None,
            "extendedProgress": None,
            "importStatus": "needs_keys",
            "note": "ASAV header parsed (set GTA6_SAVE_KEYS to decrypt full JSAV payload).",
        }

    return {
        "ok": False,
        "format": "unknown",
        "error": "Unrecognized save blob format (expected ASAV container or JSAV JSON).",
        "items": [],
        "gangDetails": {},
        "exploredRegions": None,
        "extendedProgress": None,
    }


def build_catalog_meta():
    import challenges
    import compendium
    import fog
    import fogdata
    import sidemissionsdata
    import trophydata

    regions_out = []
    for full_slug in fogdata.NAMED:
        slug = full_slug[len("region_") :] if full_slug.startswith("region_") else full_slug
        label = fog.PLACE.get(slug, slug)
        regions_out.append({"slug": slug, "name": label})

    challenge_cats = [
        {
            "id": f"0x{sid:08x}",
            "key": key,
            "label": label,
            "of": 10,
        }
        for sid, key, label in challenges.CATEGORIES
    ]
    known_challenges = [
        {"id": f"0x{cid:08x}", "title": title, "description": desc}
        for cid, (title, desc) in sorted(challenges.KNOWN.items(), key=lambda x: x[1][0].lower())
    ]

    trophies_out = [
        {
            "id": t.id,
            "name": t.name,
            "grade": t.grade,
            "hidden": bool(t.hidden),
            "req": t.req,
            "back": ["visited_regions"] if t.back and t.back[0] == "fog" else list(t.back) if isinstance(t.back, tuple) else t.back,
            "reason": t.reason,
        }
        for t in trophydata.TROPHIES
    ]

    animals_out = [
        {
            "id": f"0x{c['hash']:08x}",
            "name": c.get("name") or "",
            "label": c.get("label") or c.get("name") or "",
            "grade": c.get("grade") or "named",
        }
        for c in (compendium.CANDIDATES.get(compendium.T_ANIMALS) or [])
    ]

    side_missions_out = [
        {
            "id": f"0x{tid:08x}",
            "title": info.get("title") or f"Optional Task 0x{tid:08x}",
            "kind": "objective" if info.get("objective") else "mission",
            "chapter": info.get("chapter"),
            "players": info.get("players"),
        }
        for tid, info in sidemissionsdata.TASKS.items()
    ]
    side_missions_out.sort(key=lambda x: (x["chapter"] if isinstance(x["chapter"], int) else 99, x["title"].lower()))

    import vehicles_compendium as vc

    def classify_weapon_class(raw_name):
        s = str(raw_name or "").lower()
        if "_pistol_" in s or "revolver" in s:
            return "Pistols"
        if "_smg_" in s or "_pdw_" in s:
            return "SMGs & PDWs"
        if "_shotgun_" in s or "_sbs_" in s:
            return "Shotguns"
        if "_autorifle_" in s or "_rifle_" in s or "_tacrifle_" in s:
            return "Rifles & Carbines"
        if "_sniper_" in s or "_marksman_" in s:
            return "Sniper & Marksman"
        if "_heavy_" in s or "_launched_" in s or "mg" in s:
            return "Heavy & Launchers"
        if "_melee_" in s:
            return "Melee"
        return "Throwables & Special"

    def humanize_internal_name(raw_name, fallback_prefix=""):
        s = str(raw_name or "")
        for pfx in ("weaponspec_", "weaponkit_", "weapon_"):
            if s.startswith(pfx):
                s = s[len(pfx) :]
                break
        parts = [p for p in s.replace("_default", "").replace("_01a", "").replace("_02a", "").replace("_01", "").split("_") if p]
        if len(parts) >= 2 and parts[0] in ("melee", "pistol", "smg", "shotgun", "autorifle", "tacrifle", "heavy", "launched", "special", "proximity", "thrown"):
            parts = parts[1:]
        txt = " ".join(p.capitalize() for p in parts).strip()
        return txt or (fallback_prefix + str(raw_name or ""))

    seen_veh_hashes = set()
    vehicles_out = []
    vc_cands = compendium.CANDIDATES.get(compendium.T_VEHICLES) or []
    vc_by_name = {str(c.get("name") or "").lower(): c for c in vc_cands if isinstance(c, dict)}
    for model_key, info in vc.PAGE_OF.items():
        v_cls = info[0] if isinstance(info, (list, tuple)) and info else "Utility"
        cand = vc_by_name.get(model_key.lower())
        if cand:
            hid = f"0x{cand['hash']:08x}"
            seen_veh_hashes.add(hid)
            lbl = cand.get("label") or humanize_internal_name(cand.get("name"))
            vehicles_out.append({"id": hid, "name": cand.get("name") or model_key, "label": lbl, "vehicleClass": v_cls, "isBase": True})
        else:
            hv = compendium.joaat(model_key) if hasattr(compendium, "joaat") else None
            if hv is not None:
                hid = f"0x{hv:08x}"
                seen_veh_hashes.add(hid)
                vehicles_out.append({"id": hid, "name": model_key, "label": model_key.upper(), "vehicleClass": v_cls, "isBase": True})
    for c in vc_cands:
        if not isinstance(c, dict):
            continue
        hid = f"0x{c['hash']:08x}"
        if hid in seen_veh_hashes:
            continue
        seen_veh_hashes.add(hid)
        nm = str(c.get("name") or "").lower()
        v_cls = vc.PAGE_OF[nm][0] if nm in vc.PAGE_OF else "Utility"
        vehicles_out.append({
            "id": hid,
            "name": c.get("name") or hid,
            "label": c.get("label") or humanize_internal_name(c.get("name")),
            "vehicleClass": v_cls,
            "isBase": True,
        })

    w_cands = compendium.CANDIDATES.get(compendium.T_WEAPONS) or []
    unique_weapons_out = []
    standard_weapons_out = []
    for c in w_cands:
        if not isinstance(c, dict):
            continue
        nm = str(c.get("name") or "")
        hid = f"0x{c['hash']:08x}"
        w_cls = classify_weapon_class(nm)
        lbl = c.get("label") or humanize_internal_name(nm)
        if "weaponkit" in nm.lower():
            unique_weapons_out.append({"id": hid, "name": nm, "label": lbl, "weaponClass": w_cls})
        elif "standard" in (c.get("counts") or ()):
            standard_weapons_out.append({"id": hid, "name": nm, "label": lbl, "weaponClass": w_cls})

    return {
        "ok": True,
        "regions": regions_out,
        "challenges": {"categories": challenge_cats, "known": known_challenges, "of": 80},
        "trophies": trophies_out,
        "animals": animals_out,
        "vehicles": vehicles_out,
        "standouts": standout_catalog(),
        "extraCollectibles": additional_collectibles(),
        "weapons": {"unique": unique_weapons_out, "standard": standard_weapons_out},
        "sideMissions": side_missions_out,
    }


def connect_save_reader():
    """Fetch the pinned Save Garage input as data, never import or execute it."""
    import hashlib
    import urllib.request

    folder = Path(os.environ["LOCALAPPDATA"]) / "LootGoblinTracker" / "xbox"
    target = folder / "keys.json"
    if target.exists():
        xboxsave.parse_keys(target.read_text(encoding="utf-8"))
        return
    with urllib.request.urlopen(xboxsave.KEYS_SOURCE_URL, timeout=25) as response:
        payload = response.read(xboxsave.MAX_KEY_FILE + 1)
    if hashlib.sha256(payload).hexdigest() != xboxsave.KEYS_SOURCE_SHA256:
        raise ValueError("Unexpected input")
    keys = xboxsave.parse_keys(payload.decode("utf-8"))
    folder.mkdir(parents=True, exist_ok=True)
    with target.open("x", encoding="utf-8") as output:
        output.write(xboxsave.keys_json(keys))


def main():
    parser = argparse.ArgumentParser(description="Read-only GTA VI save parser bridge")
    parser.add_argument("save_file", nargs="?", default=None, help="Path to copied save file to parse")
    parser.add_argument("--keys", default=None, help="Optional path to save-garage keys file")
    parser.add_argument("--catalog-meta", action="store_true", help="Output extended trophies, challenges, animals, regions & side missions catalog JSON")
    parser.add_argument("--connect-saves", action="store_true")
    args = parser.parse_args()
    if args.connect_saves:
        try:
            connect_save_reader()
        except Exception as error:
            print(json.dumps({"ok": False, "reason": type(error).__name__}))
            return
        print(json.dumps({"ok": True}))
        return

    if args.catalog_meta:
        try:
            result = build_catalog_meta()
        except Exception as exc:
            result = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(result) + "\n")
        return

    if not args.save_file:
        sys.stdout.write(json.dumps({"ok": False, "error": "Missing save_file argument", "items": []}) + "\n")
        return

    try:
        result = parse_save_file(args.save_file, args.keys)
    except Exception as exc:
        result = {"ok": False, "error": str(exc), "items": []}

    sys.stdout.write(json.dumps(result) + "\n")


if __name__ == "__main__":
    main()
