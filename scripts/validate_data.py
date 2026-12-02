#!/usr/bin/env python3
"""
校验 data/ 下的品类包、模板、平台规则，并可选生成 manifest。

新流程只保留“品类知识 + 平台规则 + 图位模板”：
- 不允许 factSchema / visualNorms / mainSlotLibrary / detailModuleLibrary；
- 模板不允许 stages / visualSystem / detailRecipe。

用法：
  python3 scripts/validate_data.py
  python3 scripts/validate_data.py --write-manifest
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import jsonschema

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
PACK_DIR = DATA / "category-packs"
TEMPLATE_DIR = DATA / "templates"
PLATFORM_DIR = DATA / "platform-rules"
SCHEMA_DIR = DATA / "schemas"

CORE_SLOTS = ["packshot", "angle45", "detail", "selling_point", "scene"]
CORE_MODULES = [
    "hero",
    "specs",
    "benefits",
    "scenarios",
    "structure",
    "parameters",
    "guidance",
    "package",
]
SLOT_ROLES = {
    "packshot",
    "angle45",
    "detail",
    "selling_point",
    "scene",
    "second_selling_point",
    "function",
    "size",
    "package",
    "compare",
    "steps",
    "model",
    "parameters",
}
MODULE_ROLES = {
    "hero",
    "specs",
    "benefits",
    "parameters",
    "structure",
    "scenarios",
    "guidance",
    "service",
    "trust",
    "delivery",
    "compare",
    "package",
    "faq",
    "brand",
    "care",
    "accessories",
}
DEEP_PACKS = {"industrial", "food", "cuisine", "home", "apparel"}
LEGACY_PACK_KEYS = {"factSchema", "visualNorms", "mainSlotLibrary", "detailModuleLibrary"}
LEGACY_SUB_KEYS = {"factSchema", "visualNorms"}
LEGACY_TEMPLATE_KEYS = {"stages", "visualSystem", "detailRecipe"}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def warn(msg: str) -> None:
    warnings.append(msg)


def load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_schema(instance: Any, schema: dict[str, Any], label: str) -> None:
    validator = jsonschema.Draft202012Validator(schema)
    for e in sorted(validator.iter_errors(instance), key=lambda x: list(x.path)):
        loc = "/".join(map(str, e.path)) or "<root>"
        err(f"{label} schema [{loc}]: {e.message}")


def check_pack(pack: dict[str, Any], path: Path) -> None:
    label = f"pack:{path.stem}"
    if pack["key"] != path.stem:
        err(f"{label}: key {pack['key']} != filename")
    if pack["key"] not in DEEP_PACKS and pack.get("maturity") != "standard":
        warn(f"{label}: pack is not in DEEP_PACKS but maturity != standard")

    for key in LEGACY_PACK_KEYS:
        if key in pack:
            err(f"{label}: legacy key {key} must be removed")

    dims = [d["key"] for d in pack["sellingDimensions"]]
    if len(dims) != len(set(dims)):
        err(f"{label}: duplicate sellingDimensions keys")
    priorities = [d["priority"] for d in pack["sellingDimensions"]]
    if len(priorities) != len(set(priorities)):
        warn(f"{label}: duplicate selling dimension priorities")
    if abs(sum(s["weight"] for s in pack["decisionPath"]) - 1.0) > 0.011:
        err(f"{label}: decisionPath weights must sum to 1.0")

    policy = pack["mainSlotPolicy"]
    if set(policy["core"]) != set(CORE_SLOTS):
        err(f"{label}: mainSlotPolicy.core must be exactly {CORE_SLOTS}")
    if not set(CORE_SLOTS).issubset(set(policy["defaultOrder"])):
        err(f"{label}: mainSlotPolicy.defaultOrder missing core slots")
    for role in policy["optional"]:
        if role not in SLOT_ROLES:
            err(f"{label}: optional slot {role} is not a known role")
    for role in policy.get("platformHints", {}):
        for r in policy["platformHints"][role]:
            if r not in SLOT_ROLES:
                err(f"{label}: platformHints {role} has unknown role {r}")

    recipe = pack["detailRecipe"]
    core = recipe["core"]
    if set(core) != set(CORE_MODULES):
        err(f"{label}: detailRecipe.core must be exactly {CORE_MODULES}, got {core}")
    cond_roles = [c["role"] for c in recipe["conditional"]]
    if len(cond_roles) != len(set(cond_roles)):
        err(f"{label}: duplicate conditional roles")
    for role in cond_roles:
        if role in core:
            err(f"{label}: conditional role {role} duplicates core")
    for role in recipe["optional"]:
        if role in core or role in cond_roles:
            err(f"{label}: optional role {role} overlaps core/conditional")
    order = recipe["defaultOrder"]
    if len(order) != len(set(order)):
        err(f"{label}: duplicate roles in detailRecipe.defaultOrder")
    if not set(core).issubset(set(order)):
        err(f"{label}: defaultOrder missing core roles")
    if not (8 <= len(order) <= 12):
        err(f"{label}: defaultOrder length {len(order)} not in 8–12")
    if not (recipe["minScreens"] <= len(order) <= recipe["maxScreens"]):
        err(f"{label}: defaultOrder length {len(order)} outside min/max screens")
    for role in order:
        if role not in MODULE_ROLES:
            err(f"{label}: defaultOrder has unknown role {role}")
    for c in recipe["conditional"]:
        if c.get("defaultOn") and c["role"] not in order:
            warn(f"{label}: conditional role {c['role']} defaultOn but absent from defaultOrder")

    for sub in pack.get("subOverrides", []):
        sub_label = f"{label}/sub:{sub['subCategory']}"
        if not sub["subCategory"].startswith(pack["key"] + "."):
            err(f"{sub_label}: subCategory must start with {pack['key']}.")
        for key in LEGACY_SUB_KEYS:
            if key in sub:
                err(f"{sub_label}: legacy key {key} must be removed")
        if not any(k in sub for k in ("sellingDimensions", "detailRecipe", "compliance")):
            err(f"{sub_label}: no override content")
        if "detailRecipe" in sub:
            if set(sub["detailRecipe"]["core"]) != set(CORE_MODULES):
                err(f"{sub_label}: override detailRecipe.core must contain core modules")


def check_template(tpl: dict[str, Any], path: Path) -> None:
    label = f"template:{path.stem}"
    for key in LEGACY_TEMPLATE_KEYS:
        if key in tpl:
            err(f"{label}: legacy key {key} must be removed")

    slots = tpl["slots"]
    keys = [s["key"] for s in slots]
    if len(keys) != len(set(keys)):
        err(f"{label}: duplicate slot keys")
    orders = [s["order"] for s in slots]
    if len(orders) != len(set(orders)):
        err(f"{label}: duplicate slot orders")
    roles = [s["role"] for s in slots]
    for role in CORE_SLOTS:
        if role not in roles:
            err(f"{label}: missing core slot role {role}")
        else:
            s = next(x for x in slots if x["role"] == role)
            if not s["required"]:
                err(f"{label}: core slot {role} must be required")
    if sum(1 for s in slots if s["required"]) != 5:
        err(f"{label}: exactly 5 slots must be required")
    for s in slots:
        if s["role"] not in SLOT_ROLES:
            err(f"{label}: unknown slot role {s['role']}")
        if s["defaultRatio"] not in {"1:1", "3:4", "2:3", "9:16"}:
            err(f"{label}: invalid ratio {s['defaultRatio']}")

    modules = tpl["modules"]
    mkeys = [m["key"] for m in modules]
    if len(mkeys) != len(set(mkeys)):
        err(f"{label}: duplicate module keys")
    mroles = [m["role"] for m in modules]
    if len(mroles) != len(set(mroles)):
        err(f"{label}: duplicate module roles")
    for role in CORE_MODULES:
        if role not in mroles:
            err(f"{label}: missing core module {role}")
        else:
            m = next(x for x in modules if x["role"] == role)
            if m["tier"] != "core":
                err(f"{label}: module {role} must be core tier")
    for m in modules:
        if m["role"] not in MODULE_ROLES:
            err(f"{label}: unknown module role {m['role']}")
        if m["tier"] not in {"core", "conditional", "optional"}:
            err(f"{label}: invalid tier {m['tier']}")
    for role in ("service", "trust", "delivery"):
        if role not in mroles:
            err(f"{label}: missing conditional module {role}")
    for role in ("compare", "package", "faq", "brand", "care", "accessories"):
        if role not in mroles:
            err(f"{label}: missing optional module {role}")

    if tpl["meta"]["categoryKey"] != "generic":
        warn(f"{label}: categoryKey is {tpl['meta']['categoryKey']}, expected generic for universal template")
    if len(tpl["guards"]) < 8:
        warn(f"{label}: fewer than 8 guards")


def check_platform(rule: dict[str, Any], path: Path, tpl: dict[str, Any]) -> None:
    label = f"platform:{path.stem}"
    mi = rule["mainImages"]
    if mi["minCount"] > mi["maxCount"]:
        err(f"{label}: minCount > maxCount")
    if mi.get("whiteBgRequired") and "whiteBgIndex" not in mi:
        err(f"{label}: whiteBgRequired but no whiteBgIndex")
    if "whiteBgIndex" in mi and not (1 <= mi["whiteBgIndex"] <= mi["maxCount"]):
        err(f"{label}: whiteBgIndex outside 1..maxCount")
    if "productFill" in mi and not (mi["productFill"][0] <= mi["productFill"][1]):
        err(f"{label}: productFill must be ascending")
    order = mi.get("preferredSlotOrder", [])
    if order:
        if len(order) != len(set(order)):
            err(f"{label}: duplicate roles in preferredSlotOrder")
        if not set(CORE_SLOTS).issubset(set(order)):
            err(f"{label}: preferredSlotOrder missing core roles")
        for role in order:
            if role not in SLOT_ROLES:
                err(f"{label}: unknown preferred role {role}")
    for role in mi.get("allowedOptionalSlots", []):
        if role not in SLOT_ROLES:
            err(f"{label}: unknown optional role {role}")
        if role in CORE_SLOTS:
            warn(f"{label}: optional slot {role} is a core role")
    tpl_slots = {s["role"] for s in tpl["slots"]}
    for role in order + mi.get("allowedOptionalSlots", []):
        if role not in tpl_slots:
            err(f"{label}: role {role} not present in template slots")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write-manifest", action="store_true", help="生成 data/manifest.json")
    args = ap.parse_args()

    pack_schema = load_json(SCHEMA_DIR / "category-pack.schema.json")
    tpl_schema = load_json(SCHEMA_DIR / "template.schema.json")
    platform_schema = load_json(SCHEMA_DIR / "platform-rule.schema.json")

    pack_paths = sorted(PACK_DIR.glob("*.json"))
    tpl_paths = sorted(TEMPLATE_DIR.glob("*.json"))
    platform_paths = sorted(PLATFORM_DIR.glob("*.json"))

    if len(pack_paths) != 11:
        err(f"expected 11 category packs, found {len(pack_paths)}")
    if len(platform_paths) < 6:
        warn(f"only {len(platform_paths)} platform rules found")

    packs: dict[str, dict[str, Any]] = {}
    for p in pack_paths:
        try:
            data = load_json(p)
        except json.JSONDecodeError as e:
            err(f"{p}: invalid JSON: {e}")
            continue
        validate_schema(data, pack_schema, f"pack:{p.stem}")
        check_pack(data, p)
        if data.get("key") in packs:
            err(f"duplicate pack key {data.get('key')}")
        packs[data.get("key")] = data

    templates: dict[str, dict[str, Any]] = {}
    for p in tpl_paths:
        try:
            data = load_json(p)
        except json.JSONDecodeError as e:
            err(f"{p}: invalid JSON: {e}")
            continue
        validate_schema(data, tpl_schema, f"template:{p.stem}")
        check_template(data, p)
        templates[data["meta"]["id"]] = data

    platforms: dict[str, dict[str, Any]] = {}
    for p in platform_paths:
        try:
            data = load_json(p)
        except json.JSONDecodeError as e:
            err(f"{p}: invalid JSON: {e}")
            continue
        validate_schema(data, platform_schema, f"platform:{p.stem}")
        if templates:
            check_platform(data, p, next(iter(templates.values())))
        platforms[data["key"]] = data

    alias_map: dict[str, list[str]] = {}
    for key, pack in packs.items():
        for a in pack.get("aliases", []):
            alias_map.setdefault(a, []).append(key)
    for alias, keys in sorted(alias_map.items()):
        if len(keys) > 1:
            warn(f"alias '{alias}' shared by packs: {', '.join(keys)}")

    print(f"category packs : {len(packs)}")
    print(f"templates      : {len(templates)}")
    print(f"platform rules : {len(platforms)}")
    for key, pack in sorted(packs.items()):
        recipe = pack["detailRecipe"]
        print(
            f"  - {key:9s} {pack['maturity']:8s} dimensions={len(pack['sellingDimensions']):2d} "
            f"recipe={len(recipe['defaultOrder'])}屏"
        )

    if warnings:
        print(f"\nWARNINGS ({len(warnings)}):")
        for w in warnings:
            print("  !", w)
    if errors:
        print(f"\nERRORS ({len(errors)}):")
        for e in errors:
            print("  x", e)
        return 1
    print("\nOK: all data files are valid.")

    if args.write_manifest:
        manifest = {
            "version": "1.0.0",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "categoryPacks": [
                {
                    "key": p["key"],
                    "name": p["name"],
                    "version": p["version"],
                    "status": p["status"],
                    "maturity": p["maturity"],
                    "file": f"category-packs/{p['key']}.json",
                    "sha256": sha256(PACK_DIR / f"{p['key']}.json"),
                    "defaultDetailOrder": p["detailRecipe"]["defaultOrder"],
                    "screenRange": [p["detailRecipe"]["minScreens"], p["detailRecipe"]["maxScreens"]],
                }
                for p in sorted(packs.values(), key=lambda x: x["key"])
            ],
            "templates": [
                {
                    "id": t["meta"]["id"],
                    "name": t["meta"]["name"],
                    "version": t["meta"]["version"],
                    "categoryKey": t["meta"]["categoryKey"],
                    "file": f"templates/{t['meta']['id']}.json",
                    "sha256": sha256(TEMPLATE_DIR / f"{t['meta']['id']}.json"),
                }
                for t in sorted(templates.values(), key=lambda x: x["meta"]["id"])
            ],
            "platformRules": [
                {
                    "key": r["key"],
                    "name": r["name"],
                    "version": r["version"],
                    "file": f"platform-rules/{r['key']}.json",
                    "sha256": sha256(PLATFORM_DIR / f"{r['key']}.json"),
                }
                for r in sorted(platforms.values(), key=lambda x: x["key"])
            ],
        }
        out = DATA / "manifest.json"
        with out.open("w", encoding="utf-8") as fh:
            json.dump(manifest, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        print(f"manifest written: {out.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
