#!/usr/bin/env python3
"""
把模板 + 品类知识 + 平台规则解析成结构计划（图位/顺序/比例）。

新流程不再从候选库选策略；每张图讲什么由运行时 AI 视觉策略生成。

用法：
  python3 scripts/resolve_plan.py --pack home --platform taobao
  python3 scripts/resolve_plan.py --check-all
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from validate_data import (  # noqa: E402
    CORE_MODULES,
    CORE_SLOTS,
    PACK_DIR,
    PLATFORM_DIR,
    TEMPLATE_DIR,
    load_json,
)


def expand_recipe(recipe: dict[str, Any], has_evidence: bool = False) -> list[str]:
    """按默认顺序展开；核心必选，条件角色只保留 defaultOn，可选角色保留。"""
    del has_evidence  # 新流程不再用证据模式
    core = set(recipe["core"])
    cond = {c["role"]: c for c in recipe["conditional"]}
    optional = set(recipe["optional"])
    out: list[str] = []
    for role in recipe["defaultOrder"]:
        if role in core:
            out.append(role)
        elif role in cond:
            if cond[role].get("defaultOn"):
                out.append(role)
        elif role in optional:
            out.append(role)
    while len(out) > recipe["maxScreens"]:
        removed = False
        for i in range(len(out) - 1, -1, -1):
            if out[i] not in core:
                out.pop(i)
                removed = True
                break
        if not removed:
            break
    return out

DEFAULT_TEMPLATE = "tpl_universal_v1"


def load_pack(key: str) -> dict[str, Any]:
    return load_json(PACK_DIR / f"{key}.json")


def load_platform(key: str) -> dict[str, Any]:
    return load_json(PLATFORM_DIR / f"{key}.json")


def load_template(template_id: str) -> dict[str, Any]:
    return load_json(TEMPLATE_DIR / f"{template_id}.json")


def resolve_main(pack: dict[str, Any], platform: dict[str, Any]) -> dict[str, Any]:
    policy = pack["mainSlotPolicy"]
    platform_hint = platform["mainImages"].get("preferredSlotOrder") or policy["defaultOrder"]
    allowed_optional = set(platform["mainImages"].get("allowedOptionalSlots", []))
    pack_optional = set(policy["optional"])
    optional = allowed_optional & pack_optional

    order: list[str] = []
    for role in platform_hint:
        if role in CORE_SLOTS or role in optional:
            if role not in order:
                order.append(role)
    for role in policy["defaultOrder"]:
        if role in CORE_SLOTS and role not in order:
            order.append(role)
    max_count = platform["mainImages"]["maxCount"]
    for role in policy["optional"]:
        if len(order) >= max_count:
            break
        if role in optional and role not in order:
            order.append(role)

    white_index = platform["mainImages"].get("whiteBgIndex")
    if white_index and "packshot" in order:
        order.remove("packshot")
        order.insert(max(0, min(white_index - 1, len(order))), "packshot")

    if len(order) > max_count:
        trimmed: list[str] = []
        for role in order:
            if role in CORE_SLOTS or len(trimmed) < max_count:
                trimmed.append(role)
        order = trimmed[:max_count]

    return {
        "order": order,
        "maxCount": max_count,
        "whiteBgIndex": white_index,
        "optionalUsed": [r for r in order if r not in CORE_SLOTS],
        "droppedCore": [r for r in CORE_SLOTS if r not in order],
    }


def resolve_detail(pack: dict[str, Any]) -> list[str]:
    screens = expand_recipe(pack["detailRecipe"], has_evidence=False)
    for role in CORE_MODULES:
        if role not in screens:
            screens.append(role)
    if len(screens) < 8:
        for role in pack["detailRecipe"]["optional"]:
            if role not in screens:
                screens.append(role)
            if len(screens) >= 8:
                break
    if len(screens) > 12:
        screens = [r for r in screens if r in CORE_MODULES] + [
            r for r in screens if r not in CORE_MODULES
        ][: 12 - len(CORE_MODULES)]
    return screens


def resolve(pack_key: str, platform_key: str, template_id: str) -> dict[str, Any]:
    pack = load_pack(pack_key)
    platform = load_platform(platform_key)
    template = load_template(template_id)

    main = resolve_main(pack, platform)
    screens = resolve_detail(pack)

    slot_by_role = {s["role"]: s for s in template["slots"]}
    module_by_role = {m["role"]: m for m in template["modules"]}

    main_plan = []
    for i, role in enumerate(main["order"], 1):
        slot = slot_by_role[role]
        main_plan.append(
            {
                "order": i,
                "key": slot["key"],
                "role": role,
                "name": slot["name"],
                "required": slot["required"],
                "ratio": slot["defaultRatio"],
                "copyBudget": slot["copyBudget"],
            }
        )

    detail_plan = []
    for i, role in enumerate(screens, 1):
        module = module_by_role[role]
        detail_plan.append(
            {
                "order": i,
                "key": module["key"],
                "role": role,
                "tier": module["tier"],
                "name": module["name"],
                "ratio": module["defaultRatio"],
                "copyBudget": module["copyBudget"],
            }
        )

    return {
        "meta": {
            "resolvedAt": datetime.now(timezone.utc).isoformat(),
            "template": {"id": template["meta"]["id"], "version": template["meta"]["version"]},
            "categoryPack": {"key": pack["key"], "version": pack["version"], "maturity": pack["maturity"]},
            "platform": {"key": platform["key"], "version": platform["version"]},
        },
        "main": {
            "order": main_plan,
            "screenCount": len(main_plan),
            "maxCount": main["maxCount"],
            "whiteBgIndex": main["whiteBgIndex"],
            "optionalUsed": main["optionalUsed"],
            "decisionPath": [s["key"] for s in pack["decisionPath"]],
        },
        "detail": {
            "order": detail_plan,
            "screenCount": len(detail_plan),
            "range": [pack["detailRecipe"]["minScreens"], pack["detailRecipe"]["maxScreens"]],
            "recipe": pack["detailRecipe"],
        },
    }


def check_one(plan: dict[str, Any]) -> list[str]:
    issues: list[str] = []
    main = plan["main"]
    detail = plan["detail"]
    roles = [s["role"] for s in main["order"]]
    if set(CORE_SLOTS) - set(roles):
        issues.append(f"main missing core: {set(CORE_SLOTS) - set(roles)}")
    if len(roles) < 5:
        issues.append(f"main has only {len(roles)} slots")
    if main["whiteBgIndex"] and roles.index("packshot") + 1 != main["whiteBgIndex"]:
        issues.append(f"whiteBgIndex mismatch: packshot at {roles.index('packshot') + 1}")
    drows = [s["role"] for s in detail["order"]]
    if set(CORE_MODULES) - set(drows):
        issues.append(f"detail missing core: {set(CORE_MODULES) - set(drows)}")
    if not (8 <= len(drows) <= 12):
        issues.append(f"detail screen count {len(drows)} outside 8–12")
    if not (detail["range"][0] <= len(drows) <= detail["range"][1]):
        issues.append(f"detail screen count {len(drows)} outside pack range {detail['range']}")
    return issues


def print_plan(plan: dict[str, Any]) -> None:
    meta = plan["meta"]
    print(
        f"template   : {meta['template']['id']} v{meta['template']['version']}\n"
        f"category   : {meta['categoryPack']['key']} v{meta['categoryPack']['version']} "
        f"({meta['categoryPack']['maturity']})\n"
        f"platform   : {meta['platform']['key']} v{meta['platform']['version']}\n"
    )
    print(f"主图 {plan['main']['screenCount']} 个图位（平台上限 {plan['main']['maxCount']}）")
    for s in plan["main"]["order"]:
        flag = "必选" if s["required"] else "可选"
        print(f"  {s['order']:2d}. {s['role']:15s} {s['name']:18s} {flag} {s['ratio']:4s}")
    print(f"\n详情 {plan['detail']['screenCount']} 屏（品类范围 {plan['detail']['range'][0]}–{plan['detail']['range'][1]}）")
    for s in plan["detail"]["order"]:
        print(f"  {s['order']:2d}. {s['role']:12s} {s['tier']:12s} {s['name']:12s}")


def check_all(template_id: str) -> int:
    packs = sorted(p.stem for p in PACK_DIR.glob("*.json"))
    platforms = sorted(p.stem for p in PLATFORM_DIR.glob("*.json"))
    failures = 0
    print(f"{'pack':11s} {'platform':9s} {'main':>5s} {'detail':>7s}  status")
    for pack in packs:
        for platform in platforms:
            plan = resolve(pack, platform, template_id)
            issues = check_one(plan)
            if issues:
                failures += 1
            status = "OK" if not issues else "; ".join(issues)
            print(
                f"{pack:11s} {platform:9s} {plan['main']['screenCount']:5d} "
                f"{plan['detail']['screenCount']:7d}  {status}"
            )
    if failures:
        print(f"\n{failures} combination(s) failed")
        return 1
    print(f"\nOK: {len(packs) * len(platforms)} combinations resolved, all constraints hold.")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", default="industrial")
    ap.add_argument("--platform", default="taobao")
    ap.add_argument("--template", default=DEFAULT_TEMPLATE)
    ap.add_argument("--json", action="store_true", help="输出完整 JSON 计划")
    ap.add_argument("--out", help="把完整 JSON 计划写到文件")
    ap.add_argument("--check-all", action="store_true", help="检查 10 包 × 6 平台")
    args = ap.parse_args()

    if args.check_all:
        return check_all(args.template)

    plan = resolve(args.pack, args.platform, args.template)
    issues = check_one(plan)
    if args.json:
        print(json.dumps(plan, ensure_ascii=False, indent=2))
    else:
        print_plan(plan)
        if issues:
            print("\nISSUES:")
            for i in issues:
                print("  x", i)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"\nwritten: {out}")
    return 1 if issues else 0


if __name__ == "__main__":
    sys.exit(main())
