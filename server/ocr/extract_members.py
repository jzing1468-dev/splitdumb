#!/usr/bin/env python3
"""Extract group member names from messaging-app screenshots locally (no LLM).

Supports:
- wechat_grid: WeChat / QQ / WeCom 5-column (or N-column) rounded-avatar grid
  using dynamic ROI + lattice fitting + rec-only PP-OCRv6 small.
- member_list: Vertical member lists (WhatsApp, iMessage, Telegram, Signal,
  Messenger, Discord, Line, Slack, GroupMe) using lazy-loaded PP-OCRv6 det+rec,
  left-avatar column anchoring, subtitle suppression, ~Alias resolution, and
  UI chrome filtering.
- text_list: Plain text/bulleted/numbered name lists (Notes, chat lists).

Outputs a single JSON object to stdout.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from rapidocr import EngineType, LangRec, ModelType, OCRVersion, RapidOCR

MIN_REC_CONF = 0.35
MIN_DET_CONF = 0.40
MIN_DIFF_PIXELS = 25

HEADER_PAREN_COUNT_RE = re.compile(r"[（(]\s*(\d{1,3})\s*[）)]")
MEMBERS_SUFFIX_COUNT_RE = re.compile(
    r"\b(\d{1,3})\s*(?:members?|participants?|people|位成员|人)\b", re.IGNORECASE
)
MEMBERS_PREFIX_COUNT_RE = re.compile(
    r"\b(?:members?|participants?|people|成员)\s*[-–—·:：(\（]\s*(\d{1,3})\b",
    re.IGNORECASE,
)

TIME_RE = re.compile(r"^\d{1,2}:\d{2}(?:\s?[AaPp][Mm])?$")
BATTERY_RE = re.compile(r"^\d{1,3}\s?%$")
PHONE_RE = re.compile(r"^\+?[\d\s\-().]{7,}$")
BULLET_PREFIX_RE = re.compile(r"^\s*(?:\d{1,3}[.)、]\s*|[-•*·▪◦►▸]\s+)")
COUNT_BANNER_RE = re.compile(
    r"^\d{1,4}\s*(?:members?|participants?|people|online|offline|admins?|人|位成员)\b.*$",
    re.IGNORECASE,
)
MEMBERS_HEADER_RE = re.compile(
    r"^(?:members?|participants?|people|成员)\s*[-–—·:：(（]?\s*\d{0,4}\s*[)）]?$",
    re.IGNORECASE,
)
SUBTITLE_RE = re.compile(
    r"^(?:"
    r"last seen\b.*|online|offline|typing\.*|active\b.*|away|busy|available|"
    r"hey there!?\s*i(?:'|’)?m?\s*am\s*using\s*whatsapp.*|hey there!.*|"
    r"using whatsapp.*|at work|at school|in a meeting|can't talk.*|"
    r"added\s+(?:by|you)\b.*|joined\b.*|invited\b.*|you\b.*|"
    r"group\s*admin|admin|admins|owner|creator|moderator|mod|"
    r"@[a-z0-9_.\-]{2,}|[^@\s]+@[^@\s]+\.[^@\s]+"
    r")$",
    re.IGNORECASE,
)

UI_CHROME_EXACT = {
    "group info",
    "chat info",
    "info",
    "members",
    "group members",
    "participants",
    "people",
    "search",
    "search members",
    "search chat history",
    "add",
    "add member",
    "add members",
    "add participant",
    "add participants",
    "add people",
    "add contact",
    "add to group",
    "invite",
    "invite via link",
    "invite to group",
    "invite link",
    "group settings",
    "settings",
    "mute",
    "mute notifications",
    "notifications",
    "hide alerts",
    "share my location",
    "send my current location",
    "change name and photo",
    "edit name and photo",
    "media, links, and docs",
    "media, links and docs",
    "starred messages",
    "encryption",
    "disappearing messages",
    "chat lock",
    "group permissions",
    "exit group",
    "leave group",
    "leave chat",
    "leave this conversation",
    "report",
    "report group",
    "report and exit",
    "clear chat",
    "delete chat",
    "view all",
    "see all",
    "show more",
    "view more",
    "view past members",
    "view past participants",
    "pending requests",
    "group admin",
    "admin",
    "admins",
    "owner",
    "moderator",
    "moderators",
    "online",
    "offline",
    "done",
    "edit",
    "back",
    "cancel",
    "community",
    "group description",
    "add group description",
    "description",
    "group name",
    "group notice",
    "group qr code",
    "remark",
    "pin to top",
    "save to contacts",
    "群聊信息",
    "聊天信息",
    "群成员",
    "查看全部",
    "查看更多群成员",
    "添加成员",
    "邀请加入",
    "通过链接邀请",
    "搜索",
    "搜索聊天记录",
    "群公告",
    "群名称",
    "群聊名称",
    "群二维码",
    "备注",
    "置顶聊天",
    "消息免打扰",
    "保存到通讯录",
    "退出群聊",
    "删除并退出",
    "退出并删除",
    "管理员",
    "群主",
}

UI_CHROME_PREFIXES = (
    "add member",
    "add participant",
    "invite via",
    "invite to ",
    "search ",
    "view all",
    "see all",
    "show more",
    "view more",
    "leave ",
    "exit ",
    "report ",
    "mute ",
    "share my location",
    "send my current location",
    "messages and calls are end-to-end encrypted",
    "you created this group",
    "created by ",
    "changed the ",
)

ALLOWED_MODES = ("auto", "wechat", "list", "text")


def get_threads() -> int:
    return max(1, min(8, int(os.environ.get("OCR_THREADS", "4"))))


def build_rec_engine(num_threads: int) -> RapidOCR:
    return RapidOCR(
        params={
            "Global.use_det": False,
            "Global.use_cls": False,
            "Global.use_rec": True,
            "Global.log_level": "error",
            "EngineConfig.onnxruntime.intra_op_num_threads": num_threads,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Rec.ocr_version": OCRVersion.PPOCRV6,
            "Rec.model_type": ModelType.SMALL,
            "Rec.lang_type": LangRec.CH,
        }
    )


def build_det_rec_engine(num_threads: int) -> RapidOCR:
    return RapidOCR(
        params={
            "Global.use_det": True,
            "Global.use_cls": False,
            "Global.use_rec": True,
            "Global.log_level": "error",
            "EngineConfig.onnxruntime.intra_op_num_threads": num_threads,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Det.ocr_version": OCRVersion.PPOCRV6,
            "Det.model_type": ModelType.SMALL,
            "Det.limit_side_len": 960,
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Rec.ocr_version": OCRVersion.PPOCRV6,
            "Rec.model_type": ModelType.SMALL,
            "Rec.lang_type": LangRec.CH,
        }
    )


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def is_status_bar_noise(text: str) -> bool:
    t = text.strip()
    if not t:
        return True
    if TIME_RE.match(t) or BATTERY_RE.match(t):
        return True
    return False


def is_ui_chrome(text: str) -> bool:
    t = normalize_text(text)
    if not t:
        return True
    low = t.lower()
    if low in UI_CHROME_EXACT:
        return True
    if low.startswith(UI_CHROME_PREFIXES):
        return True
    if COUNT_BANNER_RE.match(t) or MEMBERS_HEADER_RE.match(t):
        return True
    if re.match(r"^[a-zA-Z]$", t) and t.isupper():
        # Single uppercase A-Z section divider in alphabetical member lists.
        return False
    if re.match(r"^[\d\s\-–—·•.,:/+()]+$", t):
        # Pure punctuation/digits unless it's a phone number handled separately.
        return True
    if is_status_bar_noise(t):
        return True
    return False


def find_contiguous_spans(mask: np.ndarray, min_len: int = 1) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    start = None
    for i, val in enumerate(mask):
        if val and start is None:
            start = i
        elif not val and start is not None:
            if i - start >= min_len:
                spans.append((start, i - 1))
            start = None
    if start is not None and len(mask) - start >= min_len:
        spans.append((start, len(mask) - 1))
    return spans


def detect_grid_roi(gray: np.ndarray) -> tuple[int, int, float, float, bool]:
    h, w = gray.shape
    sampled = gray[:, ::4].astype(np.float32)
    row_means = sampled.mean(axis=1)
    row_stds = sampled.std(axis=1)
    flat = row_stds < 2.5

    top_limit = max(1, int(0.12 * h))
    top_flat_means = row_means[:top_limit][flat[:top_limit]]
    bg_bar = (
        float(np.median(top_flat_means))
        if len(top_flat_means)
        else float(np.median(row_means[:top_limit]))
    )

    scan_start = int(0.06 * h)
    scan_end = int(0.35 * h)
    found_transition = False
    grid_top = 0
    bg_card = bg_bar
    for y in range(scan_start, scan_end):
        if flat[y] and abs(float(row_means[y]) - bg_bar) >= 5.0:
            grid_top = y
            end_y = min(h, y + 60)
            cand = row_means[y:end_y][
                flat[y:end_y] & (np.abs(row_means[y:end_y] - bg_bar) >= 5.0)
            ]
            bg_card = float(np.median(cand)) if len(cand) else float(row_means[y])
            found_transition = True
            break

    if not found_transition:
        all_flat_means = row_means[flat]
        bg_card = (
            float(np.median(all_flat_means))
            if len(all_flat_means)
            else float(np.median(row_means))
        )
        return 0, h, bg_bar, bg_card, False

    bottom_start = min(h - 1, grid_top + int(0.08 * w))
    matches_bar = (
        flat
        & (np.abs(row_means - bg_bar) <= 4.0)
        & (np.abs(row_means - bg_card) >= 5.0)
    )
    bar_spans = find_contiguous_spans(matches_bar[bottom_start:], min_len=8)
    grid_bottom = bottom_start + bar_spans[0][0] if bar_spans else h
    return grid_top, grid_bottom, bg_bar, bg_card, True


def detect_avatar_lattice(
    grid_bgr: np.ndarray, bg_card: float
) -> tuple[list[int], list[int], int, int, np.ndarray]:
    gh, gw = grid_bgr.shape[:2]
    gray = cv2.cvtColor(grid_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    row_stds = gray[:, ::4].std(axis=1)
    row_means = gray[:, ::4].mean(axis=1)
    card_flat = (row_stds < 2.5) & (np.abs(row_means - bg_card) <= 6.0)
    if np.any(card_flat):
        bg_pixels = grid_bgr[card_flat, ::4, :].reshape(-1, 3)
        bg_rgb = np.median(bg_pixels, axis=0).astype(np.int16)
    else:
        bg_rgb = np.array([round(bg_card)] * 3, dtype=np.int16)

    diff = np.max(np.abs(grid_bgr.astype(np.int16) - bg_rgb), axis=2) > 12

    row_active = diff.mean(axis=1)
    min_ah = max(16, int(0.08 * gw))
    max_ah = max(min_ah + 1, int(0.22 * gw))
    raw_row_spans = find_contiguous_spans(row_active > 0.08, min_len=min_ah)
    row_spans = [
        (y0, y1) for (y0, y1) in raw_row_spans if min_ah <= (y1 - y0 + 1) <= max_ah
    ]
    if not row_spans:
        return [], [], 0, 0, bg_rgb

    ah = int(round(float(np.median([y1 - y0 + 1 for (y0, y1) in row_spans]))))
    row_ys = [y0 for (y0, _y1) in row_spans]

    row_mask = np.zeros(gh, dtype=bool)
    for y0, y1 in row_spans:
        row_mask[y0 : y1 + 1] = True
    col_active = diff[row_mask, :].mean(axis=0)
    min_aw = max(16, int(0.10 * gw))
    max_aw = max(min_aw + 1, int(0.22 * gw))
    raw_col_spans = find_contiguous_spans(col_active > 0.15, min_len=min_aw)
    col_spans = [
        (x0, x1) for (x0, x1) in raw_col_spans if min_aw <= (x1 - x0 + 1) <= max_aw
    ]
    if not col_spans:
        return [], [], 0, 0, bg_rgb

    aw = int(round(float(np.median([x1 - x0 + 1 for (x0, x1) in col_spans]))))
    col_xs = [x0 for (x0, _x1) in col_spans]

    if len(col_xs) >= 2:
        pitch = float(np.median(np.diff(col_xs)))
        if pitch > aw:
            x_min = float(col_xs[0])
            while x_min - pitch >= -5:
                x_min -= pitch
            fitted = []
            cur = x_min
            while cur + aw <= gw + 5:
                fitted.append(max(0, int(round(cur))))
                cur += pitch
            if len(fitted) >= len(col_xs):
                col_xs = fitted

    return row_ys, col_xs, aw, ah, bg_rgb


def preprocess_strip(
    strip_bgr: np.ndarray,
    bg_rgb: np.ndarray,
    contrast_divisor: float = 85.0,
    pad: int = 6,
) -> np.ndarray:
    bg_gray = float(0.114 * bg_rgb[0] + 0.587 * bg_rgb[1] + 0.299 * bg_rgb[2])
    strip_gray = cv2.cvtColor(strip_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    mag = np.abs(strip_gray - bg_gray)

    ys, xs = np.where(mag > 15.0)
    if len(ys):
        y0, y1 = max(0, int(ys.min()) - 2), min(mag.shape[0], int(ys.max()) + 3)
        x0, x1 = max(0, int(xs.min()) - 2), min(mag.shape[1], int(xs.max()) + 3)
        mag = mag[y0:y1, x0:x1]

    norm = np.clip(mag / contrast_divisor * 255.0, 0.0, 255.0)
    inv = (255.0 - norm).astype(np.uint8)
    padded = cv2.copyMakeBorder(inv, pad, pad, pad * 2, pad * 2, cv2.BORDER_CONSTANT, value=255)
    return cv2.cvtColor(padded, cv2.COLOR_GRAY2BGR)


def try_wechat_grid(
    img: np.ndarray, gray: np.ndarray, num_threads: int, require_confident: bool
) -> tuple[list[dict], int | None, str] | None:
    h, w = img.shape[:2]
    grid_top, grid_bottom, bg_bar, bg_card, has_header = detect_grid_roi(gray)
    grid = img[grid_top:grid_bottom, :]
    gh, _gw = grid.shape[:2]

    row_ys, col_xs, aw, ah, bg_rgb = detect_avatar_lattice(grid, bg_card)
    if not row_ys or not col_xs:
        return None
    aspect = aw / float(max(1, ah))
    if require_confident and not (len(col_xs) >= 3 and 0.75 <= aspect <= 1.35):
        return None

    # Collect candidate non-empty name strips before initializing OCR engine.
    strips = []
    for r_idx, row_y in enumerate(row_ys):
        next_row_y = row_ys[r_idx + 1] if r_idx + 1 < len(row_ys) else gh
        y1 = row_y + ah + int(0.05 * ah)
        y2 = min(gh, next_row_y - 2, row_y + ah + int(0.45 * ah))
        if y2 <= y1:
            continue
        for col_x in col_xs:
            x1 = max(0, col_x - int(0.18 * aw))
            x2 = min(w, col_x + aw + int(0.18 * aw))
            strip = grid[y1:y2, x1:x2]
            if strip.size == 0:
                continue
            diff_px = int(
                np.sum(np.max(np.abs(strip.astype(np.int16) - bg_rgb), axis=2) > 12)
            )
            if diff_px >= MIN_DIFF_PIXELS:
                strips.append(strip)

    if require_confident and len(strips) < 2:
        return None

    engine = build_rec_engine(num_threads)

    header_text = ""
    expected_count = None
    if has_header and grid_top > int(0.06 * h):
        bg_bar_rgb = np.array([round(bg_bar)] * 3, dtype=np.int16)
        hdr_y1 = int(0.05 * h)
        hdr_y2 = max(hdr_y1 + 10, grid_top)
        hdr_x1 = int(0.20 * w)
        hdr_x2 = int(0.80 * w)
        hdr_crop = img[hdr_y1:hdr_y2, hdr_x1:hdr_x2]
        if hdr_crop.size > 0:
            hdr_prep = preprocess_strip(hdr_crop, bg_bar_rgb, contrast_divisor=140.0, pad=8)
            out = engine(hdr_prep, use_det=False, use_cls=False, use_rec=True)
            txts = getattr(out, "txts", None) or ()
            if txts:
                header_text = normalize_text(txts[0])
                m = HEADER_PAREN_COUNT_RE.search(header_text)
                if m:
                    expected_count = int(m.group(1))

    members = []
    for strip in strips:
        prep = preprocess_strip(strip, bg_rgb, contrast_divisor=85.0, pad=6)
        out = engine(prep, use_det=False, use_cls=False, use_rec=True)
        txts = getattr(out, "txts", None) or ()
        scores = getattr(out, "scores", None) or ()
        if not txts:
            continue
        name = normalize_text(txts[0])
        conf = float(scores[0]) if scores else 0.0
        if name and conf >= MIN_REC_CONF:
            members.append({"name": name, "confidence": round(conf, 4)})

    return members, expected_count, header_text


def run_det_rec_boxes(img: np.ndarray, gray: np.ndarray, num_threads: int) -> list[dict]:
    engine = build_det_rec_engine(num_threads)

    def parse_output(target_img: np.ndarray) -> list[dict]:
        out = engine(target_img, use_det=True, use_cls=False, use_rec=True)
        boxes = getattr(out, "boxes", None)
        txts = getattr(out, "txts", None)
        scores = getattr(out, "scores", None)
        if boxes is None or txts is None:
            return []
        parsed = []
        for idx, box in enumerate(boxes):
            pts = np.asarray(box, dtype=np.float32)
            x1 = float(np.min(pts[:, 0]))
            y1 = float(np.min(pts[:, 1]))
            x2 = float(np.max(pts[:, 0]))
            y2 = float(np.max(pts[:, 1]))
            text = normalize_text(txts[idx]) if idx < len(txts) else ""
            conf = float(scores[idx]) if scores is not None and idx < len(scores) else 0.0
            if not text:
                continue
            parsed.append(
                {
                    "x1": x1,
                    "y1": y1,
                    "x2": x2,
                    "y2": y2,
                    "w": max(1.0, x2 - x1),
                    "h": max(1.0, y2 - y1),
                    "cx": (x1 + x2) / 2.0,
                    "cy": (y1 + y2) / 2.0,
                    "text": text,
                    "conf": conf,
                }
            )
        return parsed

    results = parse_output(img)
    if float(np.median(gray)) < 100.0 and len(results) < 3:
        inv_results = parse_output(255 - img)
        if len(inv_results) > len(results):
            results = inv_results
    return results


def parse_expected_count(boxes: list[dict], h: int) -> tuple[int | None, str]:
    header_limit = 0.45 * h
    for b in sorted(boxes, key=lambda x: (x["y1"], x["x1"])):
        if b["cy"] > header_limit:
            continue
        t = b["text"]
        m = MEMBERS_SUFFIX_COUNT_RE.search(t)
        if m:
            val = int(m.group(1))
            if 1 <= val <= 999:
                return val, t
        m = MEMBERS_PREFIX_COUNT_RE.search(t)
        if m:
            val = int(m.group(1))
            if 1 <= val <= 999:
                return val, t
        if re.search(r"(?:chat info|群聊信息|聊天信息|group info)", t, re.IGNORECASE):
            m = HEADER_PAREN_COUNT_RE.search(t)
            if m:
                val = int(m.group(1))
                if 1 <= val <= 999:
                    return val, t
    return None, ""


def has_left_avatar(img: np.ndarray, b: dict) -> bool:
    h, w = img.shape[:2]
    ax2 = max(1, int(b["x1"] - 0.015 * w))
    ax1 = max(0, int(b["x1"] - 0.18 * w))
    if ax2 - ax1 < max(14, int(0.05 * w)):
        return False
    pad_y = max(10, int(0.045 * w))
    ay1 = max(0, int(b["cy"] - pad_y))
    ay2 = min(h, int(b["cy"] + pad_y))
    if ay2 - ay1 < 14:
        return False
    patch = img[ay1:ay2, ax1:ax2]
    if patch.size == 0:
        return False
    if float(np.std(patch)) > 14.0:
        return True
    # Compare against the strip background sampled immediately right of the patch border.
    ref_x1 = max(0, int(b["x1"] - 0.01 * w))
    ref_x2 = min(w, max(ref_x1 + 2, int(b["x1"] + 0.005 * w)))
    ref = img[ay1:ay2, ref_x1:ref_x2]
    if ref.size > 0:
        bg_rgb = np.median(ref.reshape(-1, 3), axis=0).astype(np.int16)
        diff_frac = float(
            np.mean(np.max(np.abs(patch.astype(np.int16) - bg_rgb), axis=2) > 16)
        )
        if diff_frac > 0.15:
            return True
    return False


def box_contrast(gray: np.ndarray, b: dict) -> float:
    h, w = gray.shape
    x1, y1 = max(0, int(b["x1"])), max(0, int(b["y1"]))
    x2, y2 = min(w, int(b["x2"])), min(h, int(b["y2"]))
    crop = gray[y1:y2, x1:x2]
    if crop.size == 0:
        return 0.0
    bg = float(np.median(crop))
    return float(np.percentile(np.abs(crop.astype(np.float32) - bg), 95))


def dedupe_members(members: list[dict]) -> list[dict]:
    seen = set()
    out = []
    for m in members:
        key = m["name"].lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(m)
    return out


def extract_member_list(
    img: np.ndarray, gray: np.ndarray, boxes: list[dict], require_min: int = 2
) -> list[dict] | None:
    h, w = img.shape[:2]
    candidates = [
        b
        for b in boxes
        if 0.055 * h <= b["cy"] <= 0.94 * h
        and b["conf"] >= MIN_DET_CONF
        and b["h"] >= 0.008 * h
        and not is_status_bar_noise(b["text"])
    ]
    if not candidates:
        return None

    # Find left-aligned text boxes backed by an avatar graphic to the left.
    avatar_boxes = [
        b
        for b in candidates
        if 0.10 * w <= b["x1"] <= 0.36 * w and has_left_avatar(img, b)
    ]
    if len(avatar_boxes) < require_min:
        return None

    # Cluster avatar-backed boxes by left x1 coordinate.
    tol = 0.035 * w
    clusters: list[list[dict]] = []
    for b in sorted(avatar_boxes, key=lambda item: item["x1"]):
        placed = False
        for cl in clusters:
            mean_x = float(np.mean([item["x1"] for item in cl]))
            if abs(b["x1"] - mean_x) <= tol:
                cl.append(b)
                placed = True
                break
        if not placed:
            clusters.append([b])

    best_cluster = max(clusters, key=len)
    if len(best_cluster) < require_min:
        return None

    cluster_x = float(np.median([b["x1"] for b in best_cluster]))
    # Include boxes aligned at cluster_x even if an avatar blended into bg, as long
    # as they are within the vertical span of the member rows (or slightly beyond).
    min_y = min(b["y1"] for b in best_cluster) - 0.06 * h
    max_y = max(b["y2"] for b in best_cluster) + 0.06 * h
    col_boxes = sorted(
        [
            b
            for b in candidates
            if abs(b["x1"] - cluster_x) <= tol and min_y <= b["cy"] <= max_y
        ],
        key=lambda item: (item["y1"], item["x1"]),
    )

    kept: list[dict] = []
    prev_box: dict | None = None
    prev_contrast = 0.0

    for b in col_boxes:
        t = b["text"]
        is_phone = bool(PHONE_RE.match(t))
        if not is_phone and is_ui_chrome(t):
            continue
        # Single uppercase A-Z section divider alone at row edge
        if len(t) == 1 and t.isalpha() and t.isupper():
            continue

        cur_contrast = box_contrast(gray, b)

        # Suppress subtitle lines directly beneath the previous primary name.
        if prev_box is not None:
            gap = b["y1"] - prev_box["y2"]
            is_tight_below = -2.0 <= gap <= 1.2 * prev_box["h"]
            within_row_height = (b["y2"] - prev_box["y1"]) <= 0.14 * w
            looks_subtitle = (
                bool(SUBTITLE_RE.match(t))
                or b["h"] <= prev_box["h"] * 0.94
                or (prev_contrast > 0 and cur_contrast < prev_contrast * 0.85)
                or (PHONE_RE.match(t) and not PHONE_RE.match(prev_box["text"]))
            )
            if is_tight_below and within_row_height and looks_subtitle:
                continue

        # Also skip standalone subtitle/status strings even if first in row.
        if SUBTITLE_RE.match(t):
            continue

        name = t
        conf = b["conf"]

        # WhatsApp phone-number row paired with ~Alias on the right.
        if PHONE_RE.match(name):
            alias_match = None
            for other in candidates:
                if other is b:
                    continue
                if (
                    other["x1"] > b["x2"]
                    and abs(other["cy"] - b["cy"]) <= 0.85 * b["h"]
                    and other["text"].startswith("~")
                ):
                    alias_match = other
                    break
            if alias_match:
                alias_name = alias_match["text"].lstrip("~").strip()
                if alias_name:
                    name = alias_name
                    conf = alias_match["conf"]

        if name.startswith("~"):
            name = name.lstrip("~").strip()

        if name and not is_ui_chrome(name) and len(name) <= 40:
            kept.append({"name": name, "confidence": round(conf, 4)})
            prev_box = b
            prev_contrast = cur_contrast

    members = dedupe_members(kept)
    if len(members) < require_min:
        return None
    return members


def extract_text_list(boxes: list[dict], h: int) -> list[dict]:
    candidates = [
        b
        for b in boxes
        if 0.055 * h <= b["cy"] <= 0.94 * h
        and b["conf"] >= MIN_DET_CONF
        and not is_status_bar_noise(b["text"])
    ]
    if not candidates:
        return []

    # Group boxes into horizontal reading-order lines.
    lines: list[list[dict]] = []
    for b in sorted(candidates, key=lambda item: (item["y1"], item["x1"])):
        placed = False
        for line in lines:
            ref = line[0]
            overlap = min(ref["y2"], b["y2"]) - max(ref["y1"], b["y1"])
            min_h = max(1.0, min(ref["h"], b["h"]))
            if overlap > 0.5 * min_h:
                line.append(b)
                placed = True
                break
        if not placed:
            lines.append([b])

    members = []
    for line in lines:
        line.sort(key=lambda item: item["x1"])
        joined = normalize_text(" ".join(item["text"] for item in line))
        # Strip leading list bullet or numbering ("1. ", "2、", "- ", "• ").
        cleaned = BULLET_PREFIX_RE.sub("", joined).strip()
        if not cleaned or len(cleaned) > 30:
            continue
        if is_ui_chrome(cleaned) or SUBTITLE_RE.match(cleaned):
            continue
        if len(cleaned) == 1 and not cleaned.isalpha():
            continue
        avg_conf = float(np.mean([item["conf"] for item in line]))
        members.append({"name": cleaned, "confidence": round(avg_conf, 4)})

    return dedupe_members(members)


def extract(image_path: str, mode: str = "auto") -> dict:
    t0 = time.perf_counter()
    img = cv2.imread(image_path)
    if img is None:
        raise ValueError("Unable to decode image file")

    h, w = img.shape[:2]
    if h < 40 or w < 40:
        raise ValueError("Image is too small")

    threads = get_threads()
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    members: list[dict] = []
    expected_count: int | None = None
    header_text = ""
    detected_layout = "text_list"

    if mode in ("auto", "wechat"):
        grid_res = try_wechat_grid(
            img, gray, threads, require_confident=(mode == "auto")
        )
        if grid_res is not None:
            members, expected_count, header_text = grid_res
            detected_layout = "wechat_grid"
            warnings = []
            if len(members) == 0:
                warnings.append("no_members_detected")
            if expected_count is not None and len(members) != expected_count:
                warnings.append("count_mismatch")
            return {
                "members": members,
                "expected_count": expected_count,
                "header_text": header_text,
                "detected_layout": detected_layout,
                "warnings": warnings,
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            }
        if mode == "wechat":
            return {
                "members": [],
                "expected_count": None,
                "header_text": "",
                "detected_layout": "wechat_grid",
                "warnings": ["no_members_detected"],
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            }

    # Lazy-load det+rec only for non-grid layouts.
    boxes = run_det_rec_boxes(img, gray, threads)
    expected_count, header_text = parse_expected_count(boxes, h)

    if mode == "list":
        list_res = extract_member_list(img, gray, boxes, require_min=1)
        members = list_res if list_res is not None else []
        detected_layout = "member_list"
    elif mode == "text":
        members = extract_text_list(boxes, h)
        detected_layout = "text_list"
    else:
        list_res = extract_member_list(img, gray, boxes, require_min=2)
        if list_res is not None:
            members = list_res
            detected_layout = "member_list"
        else:
            members = extract_text_list(boxes, h)
            detected_layout = "text_list"

    warnings = []
    if len(members) == 0:
        warnings.append("no_members_detected")
    if expected_count is not None and len(members) != expected_count:
        warnings.append("count_mismatch")

    return {
        "members": members,
        "expected_count": expected_count,
        "header_text": header_text,
        "detected_layout": detected_layout,
        "warnings": warnings,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("image_path")
    parser.add_argument("--mode", default="auto", choices=ALLOWED_MODES)
    args = parser.parse_args()

    if not Path(args.image_path).is_file():
        print(json.dumps({"error": "Image file not found"}), file=sys.stderr)
        return 2
    try:
        result = extract(args.image_path, mode=args.mode)
    except ValueError as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 3
    except Exception as exc:
        print(json.dumps({"error": f"OCR failed: {exc}"}), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
