#!/usr/bin/env python3
"""Generate and update static Mandarin MP3 files using edge-tts.

Scans Lesson Vocabulary, Pronunciation, and Exercises (data/lessons.json +
data/lessons.xlsx) as well as Story lines, Vocabulary, and Exercises
(data/stories.json + data/stories.xlsx). Whenever an item has spoken Mandarin
Chinese text and either:
- has an empty audio field (or a local /audio/... or assets/audio/... path whose
  .mp3 file does not exist yet), OR
- points to an auto-generated MP3 whose content/voice/rate hash no longer
  matches the current Mandarin text or audioVoice,
this script synthesizes the matching static .mp3 into assets/audio/, syncs the
updated path back to both JSON and Excel datasets, and removes unused old
auto-generated MP3 files while preserving custom/manually uploaded audio.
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
AUTO_AUDIO_PREFIXES = (
    "lesson-vocab",
    "lesson-pron",
    "lesson-ex",
    "story-line",
    "story-vocab",
    "story-ex",
)
AUTO_AUDIO_FILENAME_RE = re.compile(
    r"^(?:lesson-vocab|lesson-pron|lesson-ex|story-line|story-vocab|story-ex)-.+-\d{2,}-([a-f0-9]{8})\.mp3$",
    re.IGNORECASE,
)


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


def compute_text_digest(text: str, voice_key: str, rate: str = DEFAULT_RATE) -> str:
    return hashlib.sha1(f"{voice_key}:{rate}:{text}".encode("utf-8")).hexdigest()[:8]


def extract_auto_audio_hash(file_path: Path | None) -> str | None:
    if not file_path:
        return None
    m = AUTO_AUDIO_FILENAME_RE.fullmatch(file_path.name)
    return m.group(1).lower() if m else None


def is_auto_generated_audio_file(file_path: Path | None) -> bool:
    return extract_auto_audio_hash(file_path) is not None


def get_row_audio_value(row: dict[str, Any], audio_field: str) -> str:
    keys = ("audioUrl", "audio", "audio_url") if audio_field == "audioUrl" else ("audio", "audioUrl", "audio_url")
    for key in keys:
        val = str(row.get(key) or "").strip()
        if val:
            return val
    return ""


def set_row_audio_value(row: dict[str, Any], audio_field: str, value: str) -> None:
    row[audio_field] = value
    if audio_field == "audio":
        if "audioUrl" in row:
            row["audioUrl"] = value
        if "audio_url" in row:
            row["audio_url"] = value
    elif audio_field == "audioUrl":
        if "audio" in row:
            row["audio"] = value
        if "audio_url" in row:
            row["audio_url"] = value


def parse_iso_utc(raw_ts: Any) -> dt.datetime | None:
    raw = str(raw_ts or "").strip()
    if not raw:
        return None
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        parsed = dt.datetime.fromisoformat(raw)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        return None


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
    digest = compute_text_digest(text, voice_key, rate)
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


def maybe_refresh_json_from_newer_xlsx(
    data: dict[str, Any],
    xlsx_path: Path,
    dry_run: bool,
) -> bool:
    if not xlsx_path.exists():
        return False

    import openpyxl

    wb = openpyxl.load_workbook(xlsx_path, data_only=True, read_only=True)
    xlsx_ts_str = ""
    if "_Meta" in wb.sheetnames:
        meta_ws = wb["_Meta"]
        for row_vals in meta_ws.iter_rows(min_row=1, max_col=2, values_only=True):
            if row_vals and str(row_vals[0] or "").strip() == "updatedAt":
                xlsx_ts_str = str(row_vals[1] or "").strip()
                break

    xlsx_dt = parse_iso_utc(xlsx_ts_str)
    json_dt = parse_iso_utc(data.get("updatedAt"))
    if not xlsx_dt or not json_dt or xlsx_dt <= json_dt + dt.timedelta(seconds=1):
        wb.close()
        return False

    sheets = data.setdefault("sheets", {})
    for sheet_name in wb.sheetnames:
        if sheet_name == "_Meta":
            continue
        ws = wb[sheet_name]
        rows_iter = ws.iter_rows(values_only=True)
        header_vals = next(rows_iter, None)
        if not header_vals:
            continue
        headers = [str(h or "").strip() for h in header_vals]
        parsed_rows: list[dict[str, Any]] = []
        for vals in rows_iter:
            obj: dict[str, Any] = {}
            has_any = False
            for col_idx, header in enumerate(headers):
                if not header:
                    continue
                val = vals[col_idx] if col_idx < len(vals) else ""
                if val is None:
                    val = ""
                elif isinstance(val, str):
                    val = val.strip()
                if val != "":
                    has_any = True
                obj[header] = val
            if has_any:
                parsed_rows.append(obj)
        sheets[sheet_name] = parsed_rows

    data["updatedAt"] = xlsx_ts_str
    wb.close()
    print(f"[sync] Loaded newer sheets from {xlsx_path.name} ({xlsx_ts_str})")
    return not dry_run


def collect_referenced_audio_paths(data: dict[str, Any]) -> set[Path]:
    referenced: set[Path] = set()
    sheets = data.get("sheets") or {}
    if not isinstance(sheets, dict):
        return referenced
    for rows in sheets.values():
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            for key in ("audio", "audioUrl", "audio_url", "fullAudio", "full_audio", "url"):
                val = str(row.get(key) or "").strip()
                if not val or is_external_url(val):
                    continue
                local_path, _ = resolve_local_audio_target(val)
                if local_path:
                    referenced.add(local_path.resolve())
    return referenced


async def process_dataset(
    json_path: Path,
    xlsx_path: Path,
    specs: list[dict[str, Any]],
    default_voice: str,
    rate: str,
    dry_run: bool,
) -> tuple[int, int, int, set[Path]]:
    if not json_path.exists():
        print(f"[skip] Missing dataset JSON: {json_path.relative_to(REPO_ROOT)}")
        return 0, 0, 0, set()

    data = json.loads(json_path.read_text(encoding="utf-8"))
    json_pulled_from_xlsx = maybe_refresh_json_from_newer_xlsx(data, xlsx_path, dry_run=dry_run)
    sheets = data.get("sheets") or {}

    generated_count = 0
    updated_count = 0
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

            raw_audio = get_row_audio_value(row, audio_field)
            if raw_audio and is_external_url(raw_audio):
                skipped_count += 1
                continue

            local_path, stored_value = resolve_local_audio_target(raw_audio)
            if raw_audio and local_path is None:
                # Existing custom path outside assets/audio/; do not overwrite.
                skipped_count += 1
                continue

            spoken_text = extractor(row)
            existing_auto_hash = extract_auto_audio_hash(local_path)

            if existing_auto_hash is not None:
                if not spoken_text:
                    print(
                        f"[{'dry-run clear' if dry_run else 'clear'}] "
                        f"{json_path.name}:{sheet_name} #{idx + 1} "
                        f"removed stale auto audio (text cleared/non-spoken): {raw_audio}"
                    )
                    set_row_audio_value(row, audio_field, "")
                    sheet_modified = True
                    updated_count += 1
                    continue

                voice_key = normalize_voice_key(row.get("audioVoice"), default_voice)
                voice_name = VOICE_MAP[voice_key]
                expected_hash = compute_text_digest(spoken_text, voice_key, rate)

                if existing_auto_hash == expected_hash:
                    if local_path and local_path.exists() and local_path.stat().st_size > 0:
                        skipped_count += 1
                        continue
                    dest_path = local_path
                    next_audio_value = stored_value or f"assets/audio/{local_path.name}"
                    action_label = "generate"
                else:
                    dest_path, next_audio_value = build_deterministic_filename(
                        prefix=prefix,
                        lesson_id=row.get("lessonId"),
                        order=row.get("order") if row.get("order") not in (None, "") else idx + 1,
                        text=spoken_text,
                        voice_key=voice_key,
                        rate=rate,
                    )
                    action_label = "update"
                    updated_count += 1

                if dest_path.exists() and dest_path.stat().st_size > 0:
                    if raw_audio != next_audio_value:
                        print(
                            f"[{'dry-run relink' if dry_run else 'relink'}] "
                            f"{json_path.name}:{sheet_name} #{idx + 1} -> {next_audio_value}"
                        )
                        set_row_audio_value(row, audio_field, next_audio_value)
                        sheet_modified = True
                        if action_label != "update":
                            updated_count += 1
                    else:
                        skipped_count += 1
                    continue

                rel_dest = dest_path.relative_to(REPO_ROOT)
                print(
                    f"[{'dry-run ' + action_label if dry_run else action_label}] "
                    f"{json_path.name}:{sheet_name} #{idx + 1} "
                    f"voice={voice_name} rate={rate} -> {rel_dest} | text={spoken_text}"
                )

                if not dry_run:
                    await synthesize_mp3(spoken_text, voice_name, dest_path, rate=rate)
                set_row_audio_value(row, audio_field, next_audio_value)
                sheet_modified = True

                generated_count += 1
                continue

            # Non-auto-generated custom file in assets/audio/: keep untouched if present on disk.
            if local_path and local_path.exists() and local_path.stat().st_size > 0:
                skipped_count += 1
                continue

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
                if raw_audio != next_audio_value:
                    print(
                        f"[{'dry-run relink' if dry_run else 'relink'}] "
                        f"{json_path.name}:{sheet_name} #{idx + 1} -> {next_audio_value}"
                    )
                    set_row_audio_value(row, audio_field, next_audio_value)
                    sheet_modified = True
                    updated_count += 1
                else:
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
                set_row_audio_value(row, audio_field, next_audio_value)
                sheet_modified = True

            generated_count += 1

        if sheet_modified:
            sheets_to_sync[sheet_name] = (audio_field, rows)

    if not dry_run and (sheets_to_sync or json_pulled_from_xlsx):
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        data["updatedAt"] = now_iso
        json_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if sheets_to_sync:
            sync_xlsx_sheet(xlsx_path, sheets_to_sync, now_iso)
            print(f"[updated] Synced {', '.join(sheets_to_sync.keys())} in {json_path.name} and {xlsx_path.name}")
        else:
            print(f"[updated] Synced {json_path.name} from newer {xlsx_path.name}")

    referenced_paths = collect_referenced_audio_paths(data)
    return generated_count, updated_count, skipped_count, referenced_paths


def prune_unused_auto_audio(referenced_paths: set[Path], dry_run: bool) -> int:
    removed_count = 0
    if not AUDIO_DIR.exists():
        return 0
    for mp3_path in sorted(AUDIO_DIR.glob("*.mp3")):
        if not is_auto_generated_audio_file(mp3_path):
            continue
        if mp3_path.resolve() in referenced_paths:
            continue
        rel_path = mp3_path.relative_to(REPO_ROOT)
        print(f"[{'dry-run cleanup' if dry_run else 'cleanup'}] Removing unused old audio: {rel_path}")
        if not dry_run:
            mp3_path.unlink(missing_ok=True)
        removed_count += 1
    return removed_count


async def async_main(args: argparse.Namespace) -> int:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    default_voice = normalize_voice_key(args.default_voice, DEFAULT_VOICE_KEY)
    rate = normalize_rate(args.rate, DEFAULT_RATE)

    lessons_gen, lessons_upd, lessons_skip, lessons_refs = await process_dataset(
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

    stories_gen, stories_upd, stories_skip, stories_refs = await process_dataset(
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

    removed_count = prune_unused_auto_audio(lessons_refs | stories_refs, dry_run=args.dry_run)

    total_gen = lessons_gen + stories_gen
    total_upd = lessons_upd + stories_upd
    total_skip = lessons_skip + stories_skip
    print(
        f"Summary: generated={total_gen}, updated={total_upd}, cleaned={removed_count}, "
        f"skipped={total_skip}, rate={rate}, dry_run={args.dry_run}"
    )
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
