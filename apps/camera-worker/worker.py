"""
Chef and Me — Local Offline ML Camera Vacancy Worker.

Runs 100% locally on CPU using ONNX Runtime (YOLOv8n ONNX export).
Zero cloud AI APIs, zero video recording, zero frame uploads.
"""

from __future__ import annotations

import argparse
import os
import time
from dataclasses import dataclass
from typing import Callable, Iterable, Sequence

# COCO class IDs for YOLOv8n
CLASS_PERSON = 0
CLASS_BACKPACK = 24
CLASS_HANDBAG = 26
CLASS_CUP = 41
CLASS_BOWL = 45
BELONGING_CLASSES = {CLASS_BACKPACK, CLASS_HANDBAG, CLASS_CUP, CLASS_BOWL}


@dataclass(frozen=True)
class TableRoi:
    table_id: str
    label: str
    x: float
    y: float
    w: float
    h: float


@dataclass(frozen=True)
class DetectionBox:
    class_id: int
    confidence: float
    x1: float
    y1: float
    x2: float
    y2: float

    @property
    def cx(self) -> float:
        return (self.x1 + self.x2) / 2.0

    @property
    def cy(self) -> float:
        return (self.y1 + self.y2) / 2.0


def box_in_roi(box: DetectionBox, roi: TableRoi) -> bool:
    """Returns True if detection center falls inside the table ROI rectangle."""
    return (
        roi.x <= box.cx <= roi.x + roi.w
        and roi.y <= box.cy <= roi.y + roi.h
    )


class TableOccupancyTracker:
    """Tracks continuous empty seconds per table and fires vacancy notifications."""

    def __init__(
        self,
        confirm_secs: float = 90.0,
        cooldown_secs: float = 300.0,
        on_vacant: Callable[[str, float, int], None] | None = None,
    ) -> None:
        self.confirm_secs = confirm_secs
        self.cooldown_secs = cooldown_secs
        self.on_vacant = on_vacant
        self._empty_since: dict[str, float | None] = {}
        self._last_notified_at: dict[str, float] = {}

    def evaluate_frame(
        self,
        rois: Sequence[TableRoi],
        detections: Iterable[DetectionBox],
        now: float,
    ) -> list[str]:
        det_list = list(detections)
        triggered: list[str] = []

        for roi in rois:
            persons = 0
            belongings = 0
            for det in det_list:
                if not box_in_roi(det, roi):
                    continue
                if det.class_id == CLASS_PERSON:
                    persons += 1
                elif det.class_id in BELONGING_CLASSES:
                    belongings += 1

            # If a person is present (or bag/cup left on seat while away briefly,
            # wait for confirm_secs of 0 persons before sending the precaution prompt)
            if persons > 0:
                self._empty_since[roi.table_id] = None
                continue

            started_empty = self._empty_since.get(roi.table_id)
            if started_empty is None:
                self._empty_since[roi.table_id] = now
                continue

            empty_duration = now - started_empty
            last_sent = self._last_notified_at.get(roi.table_id)
            if empty_duration >= self.confirm_secs and (
                last_sent is None or (now - last_sent) >= self.cooldown_secs
            ):
                self._last_notified_at[roi.table_id] = now
                triggered.append(roi.table_id)
                if self.on_vacant is not None:
                    self.on_vacant(roi.table_id, empty_duration, persons)

        return triggered


class YoloOnnxDetector:
    """Lightweight offline YOLOv8n ONNX Runtime detector (no cloud calls)."""

    def __init__(self, model_path: str, conf_threshold: float = 0.35) -> None:
        import onnxruntime as ort

        self.session = ort.InferenceSession(
            model_path, providers=["CPUExecutionProvider"]
        )
        self.input_name = self.session.get_inputs()[0].name
        self.conf_threshold = conf_threshold

    def detect(self, frame_bgr) -> list[DetectionBox]:
        import cv2
        import numpy as np

        h, w = frame_bgr.shape[:2]
        resized = cv2.resize(frame_bgr, (640, 640))
        rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
        blob = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]

        outputs = self.session.run(None, {self.input_name: blob})[0]
        preds = np.squeeze(outputs).T  # shape (8400, 4 + num_classes)

        scale_x = w / 640.0
        scale_y = h / 640.0
        boxes_xywh: list[list[float]] = []
        scores: list[float] = []
        class_ids: list[int] = []

        for row in preds:
            cls_scores = row[4:]
            cls_id = int(np.argmax(cls_scores))
            conf = float(cls_scores[cls_id])
            if conf < self.conf_threshold:
                continue
            if cls_id != CLASS_PERSON and cls_id not in BELONGING_CLASSES:
                continue
            cx, cy, bw, bh = row[:4]
            x1 = float((cx - bw / 2.0) * scale_x)
            y1 = float((cy - bh / 2.0) * scale_y)
            boxes_xywh.append([x1, y1, float(bw * scale_x), float(bh * scale_y)])
            scores.append(conf)
            class_ids.append(cls_id)

        if not boxes_xywh:
            return []

        indices = cv2.dnn.NMSBoxes(
            boxes_xywh, scores, self.conf_threshold, nms_threshold=0.45
        )
        results: list[DetectionBox] = []
        for idx in indices:
            i = int(idx[0] if isinstance(idx, (list, tuple, np.ndarray)) else idx)
            x, y, bw, bh = boxes_xywh[i]
            results.append(
                DetectionBox(
                    class_id=class_ids[i],
                    confidence=scores[i],
                    x1=x,
                    y1=y,
                    x2=x + bw,
                    y2=y + bh,
                )
            )
        return results


def fetch_table_rois(api_url: str, internal_secret: str) -> tuple[bool, float, list[TableRoi]]:
    import requests

    resp = requests.get(
        f"{api_url.rstrip('/')}/api/internal/camera/rois",
        headers={"x-internal-secret": internal_secret},
        timeout=5,
    )
    resp.raise_for_status()
    data = resp.json()
    rois: list[TableRoi] = []
    for tbl in data.get("tables", []):
        roi = tbl.get("roi")
        if roi:
            rois.append(
                TableRoi(
                    table_id=tbl["id"],
                    label=tbl["label"],
                    x=float(roi["x"]),
                    y=float(roi["y"]),
                    w=float(roi["w"]),
                    h=float(roi["h"]),
                )
            )
    return (
        bool(data.get("cameraDetectionEnabled", False)),
        float(data.get("cameraEmptyConfirmSecs", 90)),
        rois,
    )


def post_table_vacant(
    api_url: str,
    internal_secret: str,
    table_id: str,
    empty_seconds: float,
    person_count: int,
) -> None:
    import requests

    resp = requests.post(
        f"{api_url.rstrip('/')}/api/internal/camera/table-vacant",
        headers={"x-internal-secret": internal_secret},
        json={
            "tableId": table_id,
            "emptySeconds": round(empty_seconds, 1),
            "personCount": person_count,
        },
        timeout=5,
    )
    resp.raise_for_status()


def run_loop(
    api_url: str,
    internal_secret: str,
    camera_source: str,
    model_path: str,
    poll_interval_secs: float = 2.0,
) -> None:
    import cv2

    detector = YoloOnnxDetector(model_path)
    src: int | str = int(camera_source) if camera_source.isdigit() else camera_source
    cap = cv2.VideoCapture(src)
    if not cap.isOpened():
        raise RuntimeError(f"Could not open camera stream: {camera_source}")

    tracker = TableOccupancyTracker(
        on_vacant=lambda tid, secs, pcount: post_table_vacant(
            api_url, internal_secret, tid, secs, pcount
        )
    )

    last_roi_sync = 0.0
    enabled = False
    rois: list[TableRoi] = []

    try:
        while True:
            now = time.monotonic()
            if now - last_roi_sync >= 30.0:
                try:
                    enabled, confirm_secs, rois = fetch_table_rois(
                        api_url, internal_secret
                    )
                    tracker.confirm_secs = confirm_secs
                    last_roi_sync = now
                except Exception as exc:
                    print(f"[camera-worker] ROI sync failed: {exc}")

            ok, frame = cap.read()
            if not ok:
                time.sleep(1.0)
                continue

            if enabled and rois:
                detections = detector.detect(frame)
                tracker.evaluate_frame(rois, detections, now)

            time.sleep(poll_interval_secs)
    finally:
        cap.release()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Chef and Me Offline ML Camera Worker")
    parser.add_argument("--api-url", default=os.getenv("API_URL", "http://localhost:3001"))
    parser.add_argument(
        "--secret",
        default=os.getenv(
            "INTERNAL_CAMERA_SECRET", "dev-camera-secret-change-in-production"
        ),
    )
    parser.add_argument("--camera", default=os.getenv("CAMERA_SOURCE", "0"))
    parser.add_argument("--model", default=os.getenv("YOLO_ONNX_PATH", "yolov8n.onnx"))
    args = parser.parse_args()
    run_loop(args.api_url, args.secret, args.camera, args.model)
