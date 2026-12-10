#!/usr/bin/env python3
"""Generate missing static Mandarin MP3 files using edge-tts.

Scans Lesson Exercises (data/lessons.json + data/lessons.xlsx) and Story
lines/exercises (data/stories.json + data/stories.xlsx). Whenever an item has
spoken Mandarin Chinese text and an empty audio field (or a local /audio/... or
assets/audio/... path whose .mp3 file does not exist yet), this script
synthesizes a static .mp3 into assets/audio/ and syncs the path back to both
the JSON and Excel datasets.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import hashlib
import json
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = REPO_ROOT / "assets" / "audio"

VOICE_MAP = {
    "female": "zh-CN-XiaoxiaoNeural",  # Natural Mainland female voice
    "male": "zh-CN-YunxiNeural",       # Natural Mainland male voice
}

DEFAULT_VOICE_KEY = "female"
DEFAULT_RATE = "-8%"

SKIP_EXERCISE_TYPES = {
    "fill-blank",
    "pinyin-write",
    "write-hanzi",
    "component-match",
    "shared-text-match",
}

HANZI_RE = re.compile(r"[\u4e00-\u9fff]")
LATIN_RE = re.compile(r"[A-Za-z]")
SAFE_SLUG_RE = re.compile(r"[^a-zA-Z0-9_-]+")


def clean_spoken_text(raw: Any) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    text = text.replace("★", " ").replace("___", "，")
    text = re.sub(r"\s+", " ", text).strip()
    return text


def has_hanzi(text: str) -> bool:
    return bool(HANZI_RE.search(text))


def extract_story_line_text(row: dict[str, Any]) -> str:
    text = clean_spoken_text(row.get("chinese"))
    if not text or not has_hanzi(text):
        return ""
    return text


def extract_pronunciation_text(row: dict[str, Any]) -> str:
    text = clean_spoken_text(row.get("chinese") or row.get("text") or "")
    if not text or not has_hanzi(text):
        return ""
    return text


def extract_vocabulary_text(row: dict[str, Any]) -> str:
    raw = (
        row.get("character")
        or row.get("word")
        or row.get("hanzi")
        or row.get("chinese")
        or ""
    )
    text = clean_spoken_text(raw)
    if not text or not has_hanzi(text):
        return ""
    return text


def extract_exercise_text(row: dict[str, Any]) -> str:
    audio_text = clean_spoken_text(row.get("audioText"))
    if audio_text and has_hanzi(audio_text):
        return audio_text

    ex_type = str(row.get("type") or "").strip().lower()
    if ex_type in SKIP_EXERCISE_TYPES:
        return ""

    raw_question = str(row.get("question") or "").strip()
    if not raw_question or "___" in raw_question:
        return ""

    question = clean_spoken_text(raw_question)
    if not has_hanzi(question):
        return ""

    hanzi_count = len(HANZI_RE.findall(question))
    latin_count = len(LATIN_RE.findall(question))
    if hanzi_count < 2 or latin_count > hanzi_count:
        return ""

    return question


def normalize_voice_key(raw_voice: Any, default_voice: str = DEFAULT_VOICE_KEY) -> str:
    val = str(raw_voice or "").strip().lower()
    if val in VOICE_MAP:
        return val
    return default_voice if default_voice in VOICE_MAP else DEFAULT_VOICE_KEY


def is_external_url(raw_url: str) -> bool:
    lower = raw_url.lower()
    return lower.startswith(("http://", "https://", "data:", "blob:", "//"))


def resolve_local_audio_target(raw_url: str) -> tuple[Path | None, str | None]:
    """Map an existing local audio path into AUDIO_DIR cleanly.

    Returns (disk_path, stored_value) when raw_url is a local audio path
    (/audio/..., audio/..., assets/audio/..., /assets/audio/...), or
    (None, None) when raw_url is empty or points outside static audio.
    """
    cleaned = str(raw_url or "").strip()
    if not cleaned:
        return None, None
    if is_external_url(cleaned):
        return None, cleaned

    no_query = cleaned.split("?", 1)[0].split("#", 1)[0].lstrip("/")
    rel_part = ""
    if no_query.startswith("assets/audio/"):
        rel_part = no_query[len("assets/audio/"):]
    elif no_query.startswith("audio/"):
        rel_part = no_query[len("audio/"):]
    else:
        return None, cleaned

    rel_path = Path(rel_part)
    if rel_path.is_absolute() or ".." in rel_path.parts or not rel_part:
        return None, cleaned

    target = (AUDIO_DIR / rel_path).resolve()
    audio_root = AUDIO_DIR.resolve()
    if target != audio_root and audio_root not in target.parents:
        return None, cleaned

    return target, cleaned


def normalize_rate(raw_rate: Any, default_rate: str = DEFAULT_RATE) -> str:
    val = str(raw_rate or "").strip()
    if re.fullmatch(r"[+-]?\d+%", val):
        return val if val[0] in ("+", "-") else f"+{val}"
    return default_rate


def build_deterministic_filename(
    prefix: str,
    lesson_id: Any,
    order: Any,
    text: str,
    voice_key: str,
    rate: str = DEFAULT_RATE,
) -> tuple[Path, str]:
    lesson_slug = SAFE_SLUG_RE.sub("-", str(lesson_id or "item").strip()).strip("-").lower() or "item"
    try:
        order_part = f"{int(float(order)):02d}"
    except (TypeError, ValueError):
        order_part = "00"
    digest = hashlib.sha1(f"{voice_key}:{rate}:{text}".encode("utf-8")).hexdigest()[:8]
    filename = f"{prefix}-{lesson_slug}-{order_part}-{digest}.mp3"
    return AUDIO_DIR / filename, f"assets/audio/{filename}"


async def synthesize_mp3(
    text: str,
    voice_name: str,
    dest_path: Path,
    rate: str = DEFAULT_RATE,
) -> None:
    import edge_tts

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    last_error: Exception | None = None

    for attempt in range(1, 4):
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                dir=dest_path.parent, suffix=".mp3.tmp", delete=False
            ) as tmp:
                tmp_path = Path(tmp.name)

            communicate = edge_tts.Communicate(text, voice_name, rate=rate)
            await communicate.save(str(tmp_path))

            if not tmp_path.exists() or tmp_path.stat().st_size < 128:
                raise RuntimeError("Generated MP3 output was empty or too small.")

            tmp_path.chmod(0o644)
            tmp_path.replace(dest_path)
            return
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            if attempt < 3:
                await asyncio.sleep(1.5 * attempt)

    raise RuntimeError(f"Failed generating {dest_path.name}: {last_error}") from last_error


def sync_xlsx_sheet(
    xlsx_path: Path,
    updates_by_sheet: dict[str, tuple[str, list[dict[str, Any]]]],
    updated_at: str,
) -> bool:
    if not xlsx_path.exists() or not updates_by_sheet:
        return False

    import openpyxl

    wb = openpyxl.load_workbook(xlsx_path)
    touched = False

    for sheet_name, (audio_field, rows) in updates_by_sheet.items():
        if sheet_name not in wb.sheetnames:
            continue
        ws = wb[sheet_name]
        headers = [str(ws.cell(row=1, column=col).value or "").strip() for col in range(1, ws.max_column + 1)]
        if audio_field not in headers:
            headers.append(audio_field)
            ws.cell(row=1, column=len(headers), value=audio_field)

        audio_col = headers.index(audio_field) + 1
        lesson_col = (headers.index("lessonId") + 1) if "lessonId" in headers else None
        order_col = (headers.index("order") + 1) if "order" in headers else None

        row_lookup: dict[tuple[str, int], int] = {}
        if lesson_col and order_col:
            for r in range(2, ws.max_row + 1):
                c_les = str(ws.cell(row=r, column=lesson_col).value or "").strip()
                c_ord = ws.cell(row=r, column=order_col).value
                if c_les and c_ord not in (None, ""):
                    try:
                        row_lookup[(c_les, int(float(c_ord)))] = r
                    except (TypeError, ValueError):
                        pass

        for idx, row_obj in enumerate(rows):
            excel_row = idx + 2
            row_lesson = str(row_obj.get("lessonId") or "").strip()
            row_order = row_obj.get("order")

            matches_direct = excel_row <= ws.max_row
            if matches_direct and lesson_col and order_col:
                cell_lesson = str(ws.cell(row=excel_row, column=lesson_col).value or "").strip()
                raw_cell_order = ws.cell(row=excel_row, column=order_col).value
                if cell_lesson and row_lesson and cell_lesson != row_lesson:
                    matches_direct = False
                elif raw_cell_order not in (None, "") and row_order not in (None, ""):
                    try:
                        if int(float(raw_cell_order)) != int(float(row_order)):
                            matches_direct = False
                    except (TypeError, ValueError):
                        pass

            if not matches_direct and row_lesson and row_order not in (None, ""):
                try:
                    excel_row = row_lookup.get((row_lesson, int(float(row_order))), -1)
                except (TypeError, ValueError):
                    excel_row = -1
                if excel_row < 2:
                    continue
            elif excel_row > ws.max_row or excel_row < 2:
                continue

            new_val = str(row_obj.get(audio_field) or "").strip()
            old_val = str(ws.cell(row=excel_row, column=audio_col).value or "").strip()
            if new_val != old_val:
                ws.cell(row=excel_row, column=audio_col, value=new_val)
                touched = True

    if touched and "_Meta" in wb.sheetnames:
        meta_ws = wb["_Meta"]
        for r in range(1, meta_ws.max_row + 1):
            if str(meta_ws.cell(row=r, column=1).value or "").strip() == "updatedAt":
                meta_ws.cell(row=r, column=2, value=updated_at)

    if touched:
        wb.save(xlsx_path)
    return touched


async def process_dataset(
    json_path: Path,
    xlsx_path: Path,
    specs: list[dict[str, Any]],
    default_voice: str,
    rate: str,
    dry_run: bool,
) -> tuple[int, int]:
    if not json_path.exists():
        print(f"[skip] Missing dataset JSON: {json_path.relative_to(REPO_ROOT)}")
        return 0, 0

    data = json.loads(json_path.read_text(encoding="utf-8"))
    sheets = data.get("sheets") or {}

    generated_count = 0
    skipped_count = 0
    sheets_to_sync: dict[str, tuple[str, list[dict[str, Any]]]] = {}

    for spec in specs:
        sheet_name = spec["sheet"]
        audio_field = spec["audio_field"]
        prefix = spec["prefix"]
        extractor = spec["extractor"]
        rows = sheets.get(sheet_name)
        if not isinstance(rows, list):
            continue

        sheet_modified = False

        for idx, row in enumerate(rows):
            if not isinstance(row, dict):
                continue

            raw_audio = str(row.get(audio_field) or "").strip()
            if raw_audio and is_external_url(raw_audio):
                skipped_count += 1
                continue

            local_path, stored_value = resolve_local_audio_target(raw_audio)
            if local_path and local_path.exists() and local_path.stat().st_size > 0:
                skipped_count += 1
                continue

            if raw_audio and local_path is None:
                # Existing custom path outside assets/audio/; do not overwrite.
                skipped_count += 1
                continue

            spoken_text = extractor(row)
            if not spoken_text:
                skipped_count += 1
                continue

            voice_key = normalize_voice_key(row.get("audioVoice"), default_voice)
            voice_name = VOICE_MAP[voice_key]

            if local_path and stored_value:
                dest_path = local_path
                next_audio_value = stored_value
            else:
                dest_path, next_audio_value = build_deterministic_filename(
                    prefix=prefix,
                    lesson_id=row.get("lessonId"),
                    order=row.get("order") if row.get("order") not in (None, "") else idx + 1,
                    text=spoken_text,
                    voice_key=voice_key,
                    rate=rate,
                )

            if dest_path.exists() and dest_path.stat().st_size > 0:
                if not raw_audio:
                    row[audio_field] = next_audio_value
                    sheet_modified = True
                skipped_count += 1
                continue

            rel_dest = dest_path.relative_to(REPO_ROOT)
            print(
                f"[{'dry-run' if dry_run else 'generate'}] "
                f"{json_path.name}:{sheet_name} #{idx + 1} "
                f"voice={voice_name} rate={rate} -> {rel_dest} | text={spoken_text}"
            )

            if not dry_run:
                await synthesize_mp3(spoken_text, voice_name, dest_path, rate=rate)
                if not raw_audio:
                    row[audio_field] = next_audio_value
                    sheet_modified = True

            generated_count += 1

        if sheet_modified:
            sheets_to_sync[sheet_name] = (audio_field, rows)

    if not dry_run and sheets_to_sync:
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        data["updatedAt"] = now_iso
        json_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        sync_xlsx_sheet(xlsx_path, sheets_to_sync, now_iso)
        print(f"[updated] Synced {', '.join(sheets_to_sync.keys())} in {json_path.name} and {xlsx_path.name}")

    return generated_count, skipped_count


async def async_main(args: argparse.Namespace) -> int:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    default_voice = normalize_voice_key(args.default_voice, DEFAULT_VOICE_KEY)
    rate = normalize_rate(args.rate, DEFAULT_RATE)

    lessons_gen, lessons_skip = await process_dataset(
        json_path=REPO_ROOT / "data" / "lessons.json",
        xlsx_path=REPO_ROOT / "data" / "lessons.xlsx",
        specs=[
            {
                "sheet": "Vocabulary",
                "audio_field": "audio",
                "prefix": "lesson-vocab",
                "extractor": extract_vocabulary_text,
            },
            {
                "sheet": "Pronunciation",
                "audio_field": "audioUrl",
                "prefix": "lesson-pron",
                "extractor": extract_pronunciation_text,
            },
            {
                "sheet": "Exercises",
                "audio_field": "audioUrl",
                "prefix": "lesson-ex",
                "extractor": extract_exercise_text,
            },
        ],
        default_voice=default_voice,
        rate=rate,
        dry_run=args.dry_run,
    )

    stories_gen, stories_skip = await process_dataset(
        json_path=REPO_ROOT / "data" / "stories.json",
        xlsx_path=REPO_ROOT / "data" / "stories.xlsx",
        specs=[
            {
                "sheet": "Story",
                "audio_field": "audio",
                "prefix": "story-line",
                "extractor": extract_story_line_text,
            },
            {
                "sheet": "Vocabulary",
                "audio_field": "audio",
                "prefix": "story-vocab",
                "extractor": extract_vocabulary_text,
            },
            {
                "sheet": "Exercises",
                "audio_field": "audioUrl",
                "prefix": "story-ex",
                "extractor": extract_exercise_text,
            },
        ],
        default_voice=default_voice,
        rate=rate,
        dry_run=args.dry_run,
    )

    total_gen = lessons_gen + stories_gen
    total_skip = lessons_skip + stories_skip
    print(f"Summary: generated={total_gen}, skipped={total_skip}, rate={rate}, dry_run={args.dry_run}")
    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Auto-generate missing Mandarin MP3 files via edge-tts.")
    parser.add_argument(
        "--default-voice",
        choices=sorted(VOICE_MAP.keys()),
        default=DEFAULT_VOICE_KEY,
        help="Fallback voice when an item does not set audioVoice (default: female).",
    )
    parser.add_argument(
        "--rate",
        default=DEFAULT_RATE,
        help="Edge-TTS speaking rate adjustment (default: -8%%).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview missing MP3 items without calling edge-tts or modifying files.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    return asyncio.run(async_main(args))


if __name__ == "__main__":
    sys.exit(main())
