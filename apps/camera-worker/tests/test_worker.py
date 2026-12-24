import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from worker import CLASS_BACKPACK, CLASS_PERSON, DetectionBox, TableOccupancyTracker, TableRoi


class CameraWorkerTests(unittest.TestCase):
    def test_triggers_vacancy_only_after_confirm_seconds_without_person(self) -> None:
        events: list[tuple[str, float, int]] = []
        tracker = TableOccupancyTracker(
            confirm_secs=90.0,
            cooldown_secs=300.0,
            on_vacant=lambda tid, secs, count: events.append((tid, secs, count)),
        )
        rois = [TableRoi(table_id="t1", label="Table 1", x=0, y=0, w=200, h=200)]

        # Person seated at t=0 -> never triggers
        tracker.evaluate_frame(
            rois,
            [DetectionBox(CLASS_PERSON, 0.9, 50, 50, 120, 150)],
            now=0.0,
        )
        self.assertEqual(events, [])

        # Person leaves at t=10 (only a backpack remains)
        tracker.evaluate_frame(
            rois,
            [DetectionBox(CLASS_BACKPACK, 0.8, 60, 60, 90, 90)],
            now=10.0,
        )
        self.assertEqual(events, [])

        # At t=80 (70s empty) -> still below 90s confirm threshold
        tracker.evaluate_frame(rois, [], now=80.0)
        self.assertEqual(events, [])

        # At t=105 (95s empty) -> triggers precaution event once
        triggered = tracker.evaluate_frame(rois, [], now=105.0)
        self.assertEqual(triggered, ["t1"])
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0][0], "t1")
        self.assertGreaterEqual(events[0][1], 95.0)
        self.assertEqual(events[0][2], 0)

        # Immediate next frame inside cooldown does NOT spam
        self.assertEqual(tracker.evaluate_frame(rois, [], now=110.0), [])

    def test_person_returning_resets_empty_timer(self) -> None:
        events: list[tuple[str, float, int]] = []
        tracker = TableOccupancyTracker(
            confirm_secs=90.0,
            cooldown_secs=300.0,
            on_vacant=lambda tid, secs, count: events.append((tid, secs, count)),
        )
        rois = [TableRoi(table_id="t1", label="Table 1", x=0, y=0, w=200, h=200)]

        tracker.evaluate_frame(rois, [], now=10.0)
        tracker.evaluate_frame(rois, [], now=80.0)
        # Person returns briefly at t=85
        tracker.evaluate_frame(
            rois,
            [DetectionBox(CLASS_PERSON, 0.9, 50, 50, 120, 150)],
            now=85.0,
        )
        # Leaves again at t=90 -> at t=110 it's only 20s empty, not 100s!
        tracker.evaluate_frame(rois, [], now=90.0)
        self.assertEqual(tracker.evaluate_frame(rois, [], now=110.0), [])
        self.assertEqual(events, [])


if __name__ == "__main__":
    unittest.main()
