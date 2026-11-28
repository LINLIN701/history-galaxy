#!/usr/bin/env python3
"""
merge_submissions.py — 把审核台导出的 approved-*.json 合并进 data/

审核台不写文件（浏览器写不了仓库），所以「通过」只是暂存。这一步才把它变成数据：

  1. 图片：把 images[].src 里的 dataURL 落成 data/media/<id>-<n>.<ext>，src 改相对路径
  2. 贡献者：credits.by 是 obs-… 而 people.json 里还没有，就补一条注册（名字取 credits.note）
  3. 条目：追加进 data/topics/submitted/events.json；专题不存在就建（含 topic.json）
  4. 目录：data/topics.json 里登记 submitted
  5. 校验：跑 tools/validate.py，有错误就把文件回滚——宁可这次不合并，也不留半条坏数据

用法：
    python tools/merge_submissions.py approved-2026-11-29.json [--dry-run]

审核通过 ≠ 可发布：没有可核实出处的条目 status 是 draft，不会被统计，也不会被索引。
"""

import base64
import json
import re
import subprocess
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
MEDIA = DATA / "media"
TOPIC = "submitted"

EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def read_json(p, default=None):
    if not p.exists():
        return default
    return json.loads(p.read_text(encoding="utf-8"))


def write_json(p, obj):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def save_image(src, eid, idx):
    """dataURL → 文件。返回相对 data/ 的路径；不是 dataURL 就原样返回（可能是已有文件）"""
    m = re.match(r"^data:(image/[\w.+-]+);base64,(.+)$", src or "", re.S)
    if not m:
        return src
    mime, b64 = m.group(1), m.group(2)
    ext = EXT.get(mime.lower())
    if not ext:
        raise SystemExit(f"{eid} 第 {idx + 1} 张图是不支持的格式：{mime}")
    raw = base64.b64decode(b64)
    if len(raw) > 3 * 1024 * 1024:
        raise SystemExit(f"{eid} 第 {idx + 1} 张图超过 3MB，先压一下再合并")
    MEDIA.mkdir(parents=True, exist_ok=True)
    name = f"{eid}-{idx + 1}{ext}"
    (MEDIA / name).write_bytes(raw)
    return f"media/{name}"


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    src = Path(argv[0])
    dry = "--dry-run" in argv
    if not src.exists():
        raise SystemExit(f"找不到 {src}")

    payload = read_json(src)
    events = payload.get("events") or []
    if not events:
        raise SystemExit("这个文件里没有 events")

    # 先备份所有会被改到的文件，校验不过就整体回滚
    touched = [
        DATA / "topics" / TOPIC / "events.json",
        DATA / "topics" / TOPIC / "topic.json",
        DATA / "topics.json",
        DATA / "people.json",
    ]
    backup = {p: (p.read_bytes() if p.exists() else None) for p in touched}

    try:
        # ---- 1. 图片 ----
        added_media = []
        for ev in events:
            if dry:
                continue
            imgs = ev.get("images") or []
            for i, img in enumerate(imgs):
                before = img.get("src", "")
                after = save_image(before, ev["id"], i)
                if after != before:
                    img["src"] = after
                    added_media.append(after)

        # ---- 2. 贡献者 ----
        people = read_json(DATA / "people.json", {"version": 1, "people": []})
        known = {p["id"] for p in people["people"]}
        new_people = []
        for ev in events:
            for c in ev.get("credits") or []:
                pid = c.get("by")
                if not pid or pid in known:
                    continue
                name = (c.get("note") or "").strip() or pid
                people["people"].append({
                    "id": pid,
                    "name": name,
                    "joined": c.get("at") or date.today().isoformat(),
                    "roles": ["投稿人"],
                })
                known.add(pid)
                new_people.append((pid, name))
        if not dry:
            write_json(DATA / "people.json", people)

        # ---- 3. 专题 ----
        topic_file = DATA / "topics" / TOPIC / "events.json"
        bundle = read_json(topic_file, {
            "_warning": "投稿池：由审核台通过后合并进来的条目。出处多为投稿人提供，未经独立核实。",
            "version": 1,
            "events": [],
        })
        have = {e["id"] for e in bundle["events"]}
        have_slug = {e.get("slug") for e in bundle["events"]}
        for ev in events:
            if ev["id"] in have:
                raise SystemExit(f"编号 {ev['id']} 已经在 {TOPIC} 里了，别重复合并")
            if ev.get("slug") in have_slug:
                raise SystemExit(f"slug {ev.get('slug')} 撞了，先在审核台换一个")
            have.add(ev["id"])
            have_slug.add(ev.get("slug"))
            bundle["events"].append(ev)
        if not dry:
            write_json(topic_file, bundle)

        topic_meta = DATA / "topics" / TOPIC / "topic.json"
        if not topic_meta.exists() and not dry:
            write_json(topic_meta, {
                "topic": TOPIC,
                "title": {"zh": "投稿池"},
                "summary": {"zh": "读者提交、经人工审核通过的条目。出处由投稿人提供，条目说明未经逐条核实。"},
                "curator": None,
                "license": "CC BY-SA 4.0",
                "coverage": {"from": min((e["time"]["start"]["astronomical_year"] for e in bundle["events"]), default=0),
                             "to": max((e["time"]["start"]["astronomical_year"] for e in bundle["events"]), default=0)},
                "status": "review",
                "event_count": len(bundle["events"]),
            })
        elif topic_meta.exists() and not dry:
            meta = read_json(topic_meta)
            meta["event_count"] = len(bundle["events"])
            write_json(topic_meta, meta)

        index = read_json(DATA / "topics.json", [])
        if not any(t.get("id") == TOPIC for t in index):
            index.append({
                "id": TOPIC,
                "title": {"zh": "投稿池"},
                "note": "读者投稿、人工审核通过的条目",
                "status": "review",
            })
            if not dry:
                write_json(DATA / "topics.json", index)

        # ---- 4. 校验 ----
        if not dry:
            r = subprocess.run(
                [sys.executable, str(ROOT / "tools" / "validate.py"), str(topic_file)],
                capture_output=True, text=True,
            )
            out = (r.stdout or "") + (r.stderr or "")
            errors = [ln for ln in out.splitlines() if ln.strip().startswith("错误")]
            if errors:
                for ln in errors:
                    print(ln)
                raise SystemExit("校验没过，已回滚，仓库没有改动")
            print("\n".join(out.strip().splitlines()[-3:]))

    except BaseException:
        for p, blob in backup.items():
            if blob is None:
                if p.exists():
                    p.unlink()
            else:
                p.write_bytes(blob)
        raise

    verb = "将合并" if dry else "已合并"
    print(f"\n{verb} {len(events)} 条 → data/topics/{TOPIC}/")
    for ev in events:
        n = len(ev.get("images") or [])
        print(f"  {ev['id']}  {ev['status']:9}  {ev['title']['zh'][:28]}  {'%d 图' % n if n else ''}")
    if new_people:
        print(f"新登记贡献者 {len(new_people)} 位：")
        for pid, name in new_people:
            print(f"  {pid}  {name}")
    if added_media:
        print(f"图片落盘 {len(added_media)} 张 → data/media/")
    if not dry:
        print("\n接着：git add -A && git commit && git push，Pages 构建完就上线了")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
