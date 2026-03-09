#!/usr/bin/env python3
"""按题号将 PDF 考题自动切分为独立图片。

功能：
1. 识别题号起始（默认识别 1~40 题，可自定义）。
2. 自动处理跨页题目：同一题若跨多页会自动拼接为一张长图。
3. 输出为 PNG 文件，文件名形如 q01.png、q02.png。

依赖：
    pip install pymupdf pillow
"""

from __future__ import annotations

import argparse
import re
from dataclasses import dataclass
from pathlib import Path
from typing import List, Sequence

import fitz  # PyMuPDF
from PIL import Image


QUESTION_PATTERN = re.compile(
    r"^\s*(?:第\s*)?(\d{1,3})\s*(?:[\.．、\)]|题)", re.UNICODE
)


@dataclass
class Marker:
    qnum: int
    page_index: int
    y_top: float


@dataclass
class Segment:
    page_index: int
    y0: float
    y1: float


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="将试卷 PDF 按题号切分为单题图片（自动拼接跨页题目）"
    )
    parser.add_argument("pdf", type=Path, help="输入 PDF 路径")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path("output_questions"),
        help="输出目录（默认 output_questions）",
    )
    parser.add_argument(
        "--count",
        type=int,
        default=40,
        help="期望题目数量（默认 40）",
    )
    parser.add_argument(
        "--dpi",
        type=int,
        default=220,
        help="导出图片 DPI（默认 220）",
    )
    parser.add_argument(
        "--prefix",
        type=str,
        default="q",
        help="输出文件名前缀（默认 q => q01.png）",
    )
    return parser.parse_args()


def extract_markers(doc: fitz.Document, count: int) -> List[Marker]:
    markers: List[Marker] = []
    for page_index, page in enumerate(doc):
        blocks = page.get_text("blocks")
        for block in blocks:
            x0, y0, _, _, text = block[:5]
            if not text:
                continue
            first_line = text.strip().splitlines()[0] if text.strip() else ""
            match = QUESTION_PATTERN.match(first_line)
            if not match:
                continue
            qnum = int(match.group(1))
            if 1 <= qnum <= count:
                markers.append(Marker(qnum=qnum, page_index=page_index, y_top=y0))
    # 去重：同一页同一题可能被识别多次，保留最上方位置
    dedup = {}
    for m in markers:
        key = (m.qnum, m.page_index)
        if key not in dedup or m.y_top < dedup[key].y_top:
            dedup[key] = m

    return sorted(dedup.values(), key=lambda m: (m.qnum, m.page_index, m.y_top))


def choose_single_marker_per_question(markers: Sequence[Marker], count: int) -> List[Marker]:
    chosen: List[Marker] = []
    for q in range(1, count + 1):
        candidates = [m for m in markers if m.qnum == q]
        if not candidates:
            continue
        chosen.append(sorted(candidates, key=lambda m: (m.page_index, m.y_top))[0])
    return chosen


def build_segments(doc: fitz.Document, starts: Sequence[Marker], count: int) -> dict[int, List[Segment]]:
    by_q = {m.qnum: m for m in starts}
    qnums = [q for q in range(1, count + 1) if q in by_q]
    segments: dict[int, List[Segment]] = {q: [] for q in qnums}

    for i, q in enumerate(qnums):
        start = by_q[q]
        end = by_q[qnums[i + 1]] if i + 1 < len(qnums) else None

        if end is None:
            last_page = len(doc) - 1
            for p in range(start.page_index, last_page + 1):
                page_h = doc[p].rect.height
                y0 = start.y_top if p == start.page_index else 0
                segments[q].append(Segment(page_index=p, y0=y0, y1=page_h))
            continue

        if start.page_index == end.page_index:
            segments[q].append(
                Segment(page_index=start.page_index, y0=start.y_top, y1=end.y_top)
            )
            continue

        # 跨页：起始页截到页底，中间页全页，结束页截到下一题起点
        start_h = doc[start.page_index].rect.height
        segments[q].append(
            Segment(page_index=start.page_index, y0=start.y_top, y1=start_h)
        )

        for p in range(start.page_index + 1, end.page_index):
            page_h = doc[p].rect.height
            segments[q].append(Segment(page_index=p, y0=0, y1=page_h))

        segments[q].append(Segment(page_index=end.page_index, y0=0, y1=end.y_top))

    return segments


def render_and_stitch(
    doc: fitz.Document, segments: Sequence[Segment], dpi: int
) -> Image.Image | None:
    if not segments:
        return None

    scale = dpi / 72.0
    matrix = fitz.Matrix(scale, scale)
    pieces: List[Image.Image] = []

    for seg in segments:
        page = doc[seg.page_index]
        rect = fitz.Rect(0, seg.y0, page.rect.width, seg.y1)
        if rect.height <= 2:
            continue
        pix = page.get_pixmap(matrix=matrix, clip=rect, alpha=False)
        img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        pieces.append(img)

    if not pieces:
        return None

    width = max(p.width for p in pieces)
    total_h = sum(p.height for p in pieces)
    canvas = Image.new("RGB", (width, total_h), "white")

    y = 0
    for p in pieces:
        canvas.paste(p, (0, y))
        y += p.height

    return canvas


def main() -> None:
    args = parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)

    doc = fitz.open(args.pdf)
    markers = extract_markers(doc, args.count)
    starts = choose_single_marker_per_question(markers, args.count)
    segments = build_segments(doc, starts, args.count)

    if not starts:
        raise SystemExit("未识别到题号。请确认 PDF 为可提取文本，或调整题号格式。")

    for qnum, segs in segments.items():
        stitched = render_and_stitch(doc, segs, args.dpi)
        if stitched is None:
            continue
        out_name = f"{args.prefix}{qnum:02d}.png"
        stitched.save(args.out_dir / out_name)

    recognized = len(segments)
    print(f"完成：识别到 {recognized}/{args.count} 题，输出目录：{args.out_dir}")
    missing = [q for q in range(1, args.count + 1) if q not in segments]
    if missing:
        print("未识别题号：", ", ".join(map(str, missing)))


if __name__ == "__main__":
    main()
