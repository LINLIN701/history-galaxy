#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
历史银河 · 数据校验器（零依赖）

用法：
    python tools/validate.py                # 校验 data/ 下全部专题
    python tools/validate.py data/topics/tea/events.json

只做「不能自动化判断之外」的硬规则检查，不判断历史内容对错。
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

ID_RE = re.compile(r"^E\d{6}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

CATEGORIES = {"person", "war", "economy", "geo", "tech", "thought", "culture", "polity", "disease"}
REGIONS = {"ea", "sea", "sa", "inner", "wa-na", "eu-med", "ssa", "am", "oceania", "global"}
KINDS = {"point", "span", "process", "series"}
STATUS = {"draft", "review", "published", "disputed"}
HISTORICITY = {"documented", "disputed", "legendary", "archaeological"}
PRECISION = {"DAY", "MONTH", "YEAR", "DECADE", "CENTURY", "MILLENNIUM", "APPROX"}
SOURCE_TYPES = {"primary_text", "archaeology", "academic", "encyclopedia", "database", "oral", "ai_draft"}
CREDIT_ROLES = {"author", "verify", "correct", "curate"}
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

# 贡献者注册表：条目里只写 id，显示名查 data/people.json
_people = json.loads((DATA / "people.json").read_text(encoding="utf-8"))["people"]
PEOPLE = {p["id"]: p for p in _people}
SYSTEM_PEOPLE = {p["id"] for p in _people if p.get("system")}

# 许可黑名单：不得进入商业化出口
NC_LICENSES = {"cc by-nc", "cc by-nc-sa", "cc by-nc-nd", "odbl"}

errors = []
warnings = []


def err(path, msg):
    errors.append(f"{path}: {msg}")


def warn(path, msg):
    warnings.append(f"{path}: {msg}")


def check_time(tp, path, label):
    if not isinstance(tp, dict):
        err(path, f"{label} 不是对象")
        return
    for key in ("astronomical_year", "precision", "raw"):
        if key not in tp:
            err(path, f"{label} 缺少 {key}")
            return
    year = tp["astronomical_year"]
    if not isinstance(year, int):
        err(path, f"{label}.astronomical_year 必须是整数")
    prec = tp["precision"]
    if prec not in PRECISION:
        err(path, f"{label}.precision 非法值 {prec}")
    if not str(tp.get("raw", "")).strip():
        err(path, f"{label}.raw 为空——原始纪年是必填的溯源底线")
    e, l = tp.get("earliest"), tp.get("latest")
    if e is not None and l is not None and e > l:
        err(path, f"{label} earliest({e}) 晚于 latest({l})")
    if e is not None and isinstance(year, int) and not (e <= year <= l):
        err(path, f"{label} 的 astronomical_year({year}) 不在 [earliest, latest] 区间内")
    if prec == "DAY" and (tp.get("month") is None or tp.get("day") is None):
        err(path, f"{label} precision=DAY 必须给 month 与 day")
    if tp.get("month") is not None and not (1 <= tp["month"] <= 12):
        err(path, f"{label}.month 超出 1-12")


def check_event(ev, path, seen_ids, seen_slugs):
    eid = ev.get("id", "?")
    p = f"{path}#{eid}"

    if not ID_RE.match(str(eid)):
        err(p, "id 必须形如 E000001（E + 6 位数字）")
    if eid in seen_ids:
        err(p, f"id 重复：{eid}")
    seen_ids.add(eid)

    slug = ev.get("slug", "")
    if not SLUG_RE.match(slug):
        err(p, f"slug 非法：{slug!r}（只允许小写字母、数字、连字符）")
    if slug in seen_slugs:
        err(p, f"slug 重复：{slug}")
    seen_slugs.add(slug)

    if ev.get("kind") not in KINDS:
        err(p, f"kind 非法：{ev.get('kind')!r}")

    title = ev.get("title")
    if not isinstance(title, dict) or not title:
        err(p, "title 必须是多语对象且至少一种语言")
    elif not title.get("zh"):
        warn(p, "title 缺少中文（当前允许，但东亚题材建议补）")

    time = ev.get("time") or {}
    if "start" not in time:
        err(p, "time.start 缺失")
    else:
        check_time(time["start"], p, "start")
    if time.get("end") is not None:
        check_time(time["end"], p, "end")
        if ev.get("kind") == "point":
            warn(p, "kind=point 却有 end——瞬时事件通常不该有结束时间")

    if ev.get("region") not in REGIONS:
        err(p, f"region 非法：{ev.get('region')!r}")

    # 跨区域条目不属于任何一栏，必须自己说清牵动了哪几栏
    touched = ev.get("regions")
    if ev.get("region") == "global":
        if not isinstance(touched, list) or len(touched) < 2:
            err(p, "region=global 时 regions 必须列出至少 2 个牵动的区域")
        else:
            for r in touched:
                if r not in REGIONS or r == "global":
                    err(p, f"regions 含非法值 {r!r}")
    elif touched:
        warn(p, "非 global 条目不需要 regions 字段（能落到一栏就落一栏）")

    cats = ev.get("categories") or []
    if not cats:
        err(p, "categories 至少一项")
    for c in cats:
        if c not in CATEGORIES:
            err(p, f"categories 含非法值 {c!r}")

    rank = ev.get("rank")
    if not isinstance(rank, int) or not (1 <= rank <= 5):
        err(p, f"rank 必须是 1-5 的整数，当前 {rank!r}")

    if ev.get("status") not in STATUS:
        err(p, f"status 非法：{ev.get('status')!r}")

    if ev.get("historicity") and ev["historicity"] not in HISTORICITY:
        err(p, f"historicity 非法：{ev['historicity']!r}")

    part_of = ev.get("part_of")
    if part_of is not None and not ID_RE.match(str(part_of)):
        err(p, f"part_of 必须是条目 id，当前 {part_of!r}")

    claims = ev.get("claims") or []
    status = ev.get("status")
    if status == "published" and not claims:
        err(p, "status=published 但没有任何出处（claims 为空）——不允许发布无出处条目")
    for i, c in enumerate(claims):
        cp = f"{p}.claims[{i}]"
        if c.get("source_type") not in SOURCE_TYPES:
            err(cp, f"source_type 非法：{c.get('source_type')!r}")
        if not c.get("license"):
            err(cp, "license 必填（记录来源真实许可）")
        elif str(c["license"]).strip().lower() in NC_LICENSES:
            warn(cp, f"来源许可为 {c['license']}（非商用/传染性），该条不得用于商业化出口")
        if c.get("source_type") == "ai_draft" and status == "published":
            err(cp, "ai_draft 来源的条目不得直接 published，必须经人类认领补证")

    prov = ev.get("provenance") or {}
    if prov.get("ai_assisted") and status in ("published", "review"):
        warn(p, "AI 辅助生成的条目处于 review/published，需确认已人工核过")

    check_credits(ev, p)


def check_credits(ev, p):
    """署名是硬底线：一条没有署名的事件，无法进入贡献墙，等于匿名投放。"""
    credits = ev.get("credits")
    if not isinstance(credits, list) or not credits:
        err(p, "credits 缺失或为空——每条都必须写清是谁做的（AI 起草也要写 by: ai-collab）")
        return

    seen = set()
    authors = []
    for i, c in enumerate(credits):
        cp = f"{p}.credits[{i}]"
        if not isinstance(c, dict):
            err(cp, "不是对象")
            continue
        by = c.get("by")
        if by not in PEOPLE:
            err(cp, f"by={by!r} 不在 data/people.json 里——先注册贡献者，再署名")
        role = c.get("role")
        if role not in CREDIT_ROLES:
            err(cp, f"role 非法：{role!r}（可选 author / verify / correct / curate）")
        at = c.get("at")
        if not DATE_RE.match(str(at or "")):
            err(cp, f"at 必须是 YYYY-MM-DD，当前 {at!r}")
        if (by, role) in seen:
            warn(cp, f"({by}, {role}) 重复出现，合并成一条更清楚")
        seen.add((by, role))
        if role == "author":
            authors.append(by)

    if not authors:
        err(p, "credits 里没有一条 role=author——这条是谁新增的？")
    elif all(a in SYSTEM_PEOPLE for a in authors):
        # 这正是现在全部 42 条的真实状态，用警告而不阻断：项目刚起步，允许先有骨架
        warn(p, "该条没有任何真人作者（只有 AI 起草）——需要有人认领并补出处才算点亮")


def check_file(path: Path):
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as ex:
        errors.append(f"{path}: JSON 解析失败 —— {ex}")
        return 0
    events = payload.get("events") if isinstance(payload, dict) else payload
    if not isinstance(events, list):
        errors.append(f"{path}: 顶层应为 events 数组")
        return 0
    seen_ids, seen_slugs = set(), set()
    for ev in events:
        check_event(ev, str(path), seen_ids, seen_slugs)
    # 引用完整性
    for ev in events:
        pid = ev.get("part_of")
        if pid and pid not in seen_ids:
            warn(f"{path}#{ev.get('id')}", f"part_of 指向不存在的条目 {pid}")
        for r in ev.get("related") or []:
            if r.get("id") not in seen_ids:
                warn(f"{path}#{ev.get('id')}", f"related 指向不存在的条目 {r.get('id')}")
    return len(events)


def main():
    targets = [Path(a) for a in sys.argv[1:]] or sorted(DATA.glob("topics/*/events.json"))
    if not targets:
        print("没有找到 data/topics/*/events.json")
        return 0

    total = 0
    for t in targets:
        n = check_file(t)
        total += n
        print(f"  {t.relative_to(ROOT) if t.is_relative_to(ROOT) else t}: {n} 条")

    print()
    for w in warnings:
        print(f"警告  {w}")
    for e in errors:
        print(f"错误  {e}")

    print()
    print(f"合计 {total} 条 | 错误 {len(errors)} | 警告 {len(warnings)}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
