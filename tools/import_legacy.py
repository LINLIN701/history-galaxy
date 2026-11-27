#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 ChronoAtlas/index.html 里的内联 EVENTS 数组，转成符合 data/schema 的事件数据。

一次性脚本，但保留在仓库里，用于留痕：这批数据由 Gemini 起草、未经逐条核实，
因此一律标 status=draft、provenance.ai_assisted=true，不得直接发布。

用法：
    python tools/import_legacy.py
"""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "ChronoAtlas" / "index.html"
OUT = ROOT / "data" / "topics" / "tech-legacy"

REGION = {
    "east_asia": "ea",
    "med_europe": "eu-med",
    "west_asia_na": "wa-na",
    "south_asia": "sa",
    "americas": "am",
}

CIV_ZH = {
    "east_asia": "东亚",
    "med_europe": "欧洲与地中海",
    "west_asia_na": "西亚与北非",
    "south_asia": "南亚",
    "americas": "美洲",
}

# 关键词 → 分类
CAT_RULES = [
    ("瘟疫", "disease"),
    ("疾病", "disease"),
    ("战", "war"),
    ("役", "war"),
    ("军", "war"),
    ("贸易", "economy"),
    ("经济", "economy"),
    ("商", "economy"),
    ("科技", "tech"),
    ("技术", "tech"),
    ("印刷", "tech"),
    ("思想", "thought"),
    ("哲学", "thought"),
    ("宗教", "thought"),
    ("政法", "polity"),
    ("制度", "polity"),
    ("法律", "polity"),
    ("文化", "culture"),
    ("艺术", "culture"),
    ("地理", "geo"),
    ("探索", "geo"),
]

RANK4 = {
    "apollo", "watt", "newton", "columbus", "gutenberg", "black_death",
    "qin_unify", "alexander", "confucius", "buddha", "giza", "cuneiform",
    "hammurabi", "silk_road", "paper", "punic2", "hijra",
}

PROCESS = {"silk_road", "maya_classic"}


def extract_events(text: str) -> list:
    m = re.search(r"const EVENTS = \[(.*?)\n  \];", text, re.S)
    if not m:
        raise SystemExit("找不到 EVENTS 数组")
    body = m.group(1)
    # 按顶层花括号切块
    blocks, depth, buf = [], 0, []
    for ch in body:
        if ch == "{":
            depth += 1
        if depth:
            buf.append(ch)
        if ch == "}":
            depth -= 1
            if depth == 0:
                blocks.append("".join(buf))
                buf = []
    out = []
    for b in blocks:
        js = b.replace("'", '"')
        js = re.sub(r"(\w+):", r'"\1":', js)          # 未加引号的键
        js = re.sub(r",\s*([}\]])", r"\1", js)         # 尾逗号
        try:
            out.append(json.loads(js))
        except json.JSONDecodeError as ex:
            print(f"跳过一块，解析失败：{ex}\n{b[:120]}")
    return out


def pick_categories(domain: str) -> list:
    cats = []
    for kw, cat in CAT_RULES:
        if kw in domain and cat not in cats:
            cats.append(cat)
    return cats or ["culture"]


def main():
    events = extract_events(SRC.read_text(encoding="utf-8"))
    print(f"读到 {len(events)} 条")

    out = []
    for i, ev in enumerate(events):
        eid = f"E{101 + i:06d}"
        slug = ev["id"].replace("_", "-")
        civ = ev.get("civ", "")
        year = int(ev["year"])
        prec = ev.get("precision", "YEAR")
        earliest = ev.get("start_earliest")
        latest = ev.get("start_latest")
        start = {
            "astronomical_year": year,
            "month": None,
            "day": None,
            "earliest": int(earliest) if earliest is not None else None,
            "latest": int(latest) if latest is not None else None,
            "precision": prec,
            "raw": ev.get("calendar_origin") or str(year),
            "calendar": "unspecified",
        }
        item = {
            "id": eid,
            "slug": slug,
            "kind": "process" if ev["id"] in PROCESS else "point",
            "title": {"zh": ev["title"]},
            "summary": {"zh": ev.get("summary", "")},
            "time": {"start": start, "end": None},
            "places": [],
            "region": REGION.get(civ, "global"),
            "civilizations": [CIV_ZH.get(civ, "跨洲")],
            "categories": pick_categories(ev.get("domain", "")),
            "rank": 4 if ev["id"] in RANK4 else 3,
            "historicity": "documented",
            "part_of": None,
            "related": [],
            "claims": [],
            "status": "draft",
            "provenance": {
                "created_by": None,
                "created_at": "2026-11-27",
                "ai_assisted": True,
                "ai_model": "Gemini（经 v2.0 设计书原型）",
                "prompt_version": "legacy-v2.0",
                "topic": "tech-legacy",
            },
        }
        out.append(item)

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "events.json").write_text(
        json.dumps(
            {
                "_warning": "由 ChronoAtlas/index.html 内联数据迁移而来（Gemini 起草），未经逐条核实，不得直接发布。",
                "version": 1,
                "events": out,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    topic = {
        "topic": "tech-legacy",
        "title": {"zh": "技术与全球联络（原型迁移）"},
        "summary": {"zh": "从楔形文字到阿波罗登月，27 条标志性节点。原为 v2.0 设计书中的交互原型数据。"},
        "curator": None,
        "license": "CC BY-SA 4.0",
        "coverage": {"from": min(e["time"]["start"]["astronomical_year"] for e in out),
                     "to": max(e["time"]["start"]["astronomical_year"] for e in out)},
        "status": "demo",
    }
    (OUT / "topic.json").write_text(
        json.dumps(topic, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"写入 {OUT / 'events.json'}")


if __name__ == "__main__":
    main()
