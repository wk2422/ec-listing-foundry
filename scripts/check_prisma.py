#!/usr/bin/env python3
"""
轻量 Prisma Schema 静态检查（不依赖 Prisma CLI）。

检查：
  - model/enum 重名、关系目标是否存在；
  - @relation 两侧是否成对、命名是否一致；
  - fields/references 是否指向真实字段；
  - @@unique/@@index 字段是否存在；
  - enum 默认值是否存在；
  - 每个 model 是否有 @id。

注意：这不是 Prisma 官方校验器，只用于当前环境没有 Prisma CLI 时的兜底。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

SCHEMA = Path(__file__).resolve().parents[1] / "prisma" / "schema.prisma"
SCALARS = {"String", "Int", "BigInt", "Float", "Decimal", "Boolean", "DateTime", "Json", "Bytes"}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def warn(msg: str) -> None:
    warnings.append(msg)


def parse_list(attr: str, key: str) -> list[str]:
    m = re.search(rf"{key}\s*:\s*\[([^\]]*)\]", attr)
    if not m:
        return []
    return [x.strip() for x in m.group(1).split(",") if x.strip()]


def parse_schema(text: str):
    text = re.sub(r"//.*", "", text)
    models: dict[str, dict] = {}
    enums: dict[str, list[str]] = {}
    for m in re.finditer(r"model\s+(\w+)\s*\{(.*?)\n\}", text, re.S):
        name, body = m.group(1), m.group(2)
        fields = []
        block_attrs = []
        for raw in body.splitlines():
            line = raw.strip()
            if not line:
                continue
            if line.startswith("@@"):
                block_attrs.append(line)
                continue
            fm = re.match(r"^(\w+)\s+([A-Za-z_]\w*)(\[\])?(\?)?(?:\s+(.*))?$", line)
            if not fm:
                err(f"{name}: cannot parse field line: {line}")
                continue
            fname, ftype, is_list, is_opt, attrs = fm.groups()
            fields.append(
                {
                    "name": fname,
                    "type": ftype,
                    "list": bool(is_list),
                    "optional": bool(is_opt),
                    "attrs": attrs or "",
                }
            )
        models[name] = {"fields": fields, "attrs": block_attrs}
    for m in re.finditer(r"enum\s+(\w+)\s*\{(.*?)\n\}", text, re.S):
        enums[m.group(1)] = [x.strip() for x in m.group(2).splitlines() if x.strip() and not x.strip().startswith("//")]
    return models, enums


def check() -> int:
    text = SCHEMA.read_text(encoding="utf-8")
    models, enums = parse_schema(text)
    if not models:
        err("no models parsed")
        return 1

    if "provider = \"postgresql\"" not in text:
        err("datasource provider must be postgresql")

    # 重名
    names = list(models) + list(enums)
    dup = {n for n in names if names.count(n) > 1}
    for n in dup:
        err(f"duplicate model/enum name: {n}")

    maps: set[str] = set()
    for mname, model in models.items():
        fields = model["fields"]
        field_names = {f["name"] for f in fields}
        if len(field_names) != len(fields):
            err(f"{mname}: duplicate field names")
        if not any("@id" in f["attrs"] for f in fields):
            err(f"{mname}: no @id field")
        if sum(1 for f in fields if "@id" in f["attrs"]) > 1:
            err(f"{mname}: multiple @id fields")

        for f in fields:
            ftype = f["type"]
            if ftype not in SCALARS and ftype not in models and ftype not in enums:
                err(f"{mname}.{f['name']}: unknown type {ftype}")
            # enum default
            dm = re.search(r"@default\((\w+)\)", f["attrs"])
            if dm and ftype in enums and not f["list"]:
                if dm.group(1) not in enums[ftype]:
                    err(f"{mname}.{f['name']}: default {dm.group(1)} not in enum {ftype}")

        for attr in model["attrs"]:
            mm = re.match(r"@@map\(\"([^\"]+)\"\)", attr)
            if mm:
                if mm.group(1) in maps:
                    err(f"{mname}: duplicate @@map {mm.group(1)}")
                maps.add(mm.group(1))
            um = re.match(r"@@unique\(\[([^\]]+)\]\)", attr)
            if um:
                for part in [p.strip() for p in um.group(1).split(",")]:
                    base = part.split("(")[0].strip()
                    if base not in field_names:
                        err(f"{mname}: @@unique references unknown field {base}")
            im = re.match(r"@@index\(\[([^\]]+)\]\)", attr)
            if im:
                for part in [p.strip() for p in im.group(1).split(",")]:
                    base = part.split("(")[0].strip()
                    if base not in field_names:
                        err(f"{mname}: @@index references unknown field {base}")

    # 关系检查
    relation_fields = []
    for mname, model in models.items():
        for f in model["fields"]:
            if f["type"] in models:
                # Prisma 允许反向关系字段省略 @relation；只有 owning side（带 fields:）必须写。
                if "fields" in f["attrs"] and "relation" not in f["attrs"]:
                    err(f"{mname}.{f['name']}: owning relation must use @relation")
                    continue
                name_m = re.search(r"@relation\(\s*(?:\"([^\"]+)\")?", f["attrs"])
                rel_name = name_m.group(1) if name_m else None
                owns = bool(re.search(r"fields\s*:", f["attrs"]))
                relation_fields.append((mname, f, rel_name, owns))

    def opposite_candidates(mname: str, f: dict, rel_name: str | None):
        target = f["type"]
        out = []
        for g in models[target]["fields"]:
            if g["type"] != mname:
                continue
            gm = re.search(r"@relation\(\s*(?:\"([^\"]+)\")?", g["attrs"])
            gname = gm.group(1) if gm else None
            if gname == rel_name:
                out.append(g)
        return out

    for mname, f, rel_name, owns in relation_fields:
        target = f["type"]
        if target not in models:
            err(f"{mname}.{f['name']}: relation target {target} missing")
            continue
        if owns:
            fields = parse_list(f["attrs"], "fields")
            refs = parse_list(f["attrs"], "references")
            if not fields:
                err(f"{mname}.{f['name']}: @relation with no fields")
            if not refs:
                err(f"{mname}.{f['name']}: @relation with no references")
            cur_names = {x["name"] for x in models[mname]["fields"]}
            tgt_names = {x["name"] for x in models[target]["fields"]}
            for x in fields:
                if x not in cur_names:
                    err(f"{mname}.{f['name']}: fields references unknown {x}")
            for x in refs:
                if x not in tgt_names:
                    err(f"{mname}.{f['name']}: references unknown {target}.{x}")
        opp = opposite_candidates(mname, f, rel_name)
        if len(opp) != 1:
            err(
                f"{mname}.{f['name']} -> {target}: expected 1 opposite relation "
                f"(name={rel_name!r}), found {len(opp)}"
            )
        else:
            # 一侧有 fields，另一侧不应有 fields
            g = opp[0]
            g_owns = bool(re.search(r"fields\s*:", g["attrs"]))
            if owns and g_owns:
                warn(f"{mname}.{f['name']} <-> {target}.{g['name']}: both sides own fields (1:1 only)")
            if not owns and not g_owns:
                err(f"{mname}.{f['name']} <-> {target}.{g['name']}: neither side owns fields")

    # 关系名计数：每个命名关系应恰好出现 2 次
    counts: dict[str, int] = {}
    for _, f, rel_name, _ in relation_fields:
        if rel_name:
            counts[rel_name] = counts.get(rel_name, 0) + 1
    for name, n in counts.items():
        if n != 2:
            err(f"relation {name}: expected 2 sides, found {n}")

    print(f"models: {len(models)}, enums: {len(enums)}, relations: {len(relation_fields)}")
    if warnings:
        print(f"warnings: {len(warnings)}")
        for w in warnings:
            print("  !", w)
    if errors:
        print(f"errors: {len(errors)}")
        for e in errors:
            print("  x", e)
        return 1
    print("OK: Prisma schema static checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(check())
