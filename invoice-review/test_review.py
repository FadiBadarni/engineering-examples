"""Regression tests for the fictional two-order example."""

from __future__ import annotations

import copy
import unittest
from itertools import permutations
from typing import Any

from review import MODELS, read, results, review, score, within


class TestReview(unittest.TestCase):
    def setUp(self) -> None:
        data = read("fixtures.json")
        self.orders = data["orders"]
        self.seen = {(a, b) for a, b in data["seen"]}
        self.replies = read(MODELS[0] + ".json")

    def check(self, body: Any) -> str:
        return review(body, self.orders, self.seen, check_lines=True)

    def test_prelabelled_cases(self) -> None:
        for model in MODELS:
            rows = results(model)
            self.assertEqual(len(rows), 18)
            for row in rows:
                self.assertEqual(row["lines"], row["expected"], msg=row["case"])
            self.assertEqual(
                score(rows, "header"),
                {
                    "flagged": 6,
                    "missed": 5,
                    "extra_reviews": 0,
                    "valid_matches": 7,
                },
            )
            self.assertEqual(
                score(rows, "lines"),
                {
                    "flagged": 11,
                    "missed": 0,
                    "extra_reviews": 0,
                    "valid_matches": 7,
                },
            )

    def test_independent_extractions_agreed(self) -> None:
        self.assertEqual(self.replies, read(MODELS[1] + ".json"))

    def test_price_boundaries(self) -> None:
        for direction in (1, -1):
            for shift in (0, 19, 20, 21):
                self.assertEqual(within(4000 + shift * direction, 4000), shift <= 20)

    def test_split_lines_in_every_order(self) -> None:
        record = self.replies["07"]
        for order in permutations(record["lines"]):
            self.assertEqual(self.check({**record, "lines": list(order)}), "match")

    def test_same_total_different_quantities(self) -> None:
        first, second = self.replies["01"], self.replies["03"]
        self.assertEqual(first["net"], second["net"])
        self.assertEqual(self.check(first), "match")
        self.assertEqual(self.check(second), "quantity")

    def test_equal_opposite_price_changes(self) -> None:
        # The printed amount remains 100.00 even as the two unit prices diverge.
        for cents in range(-20, 21):
            a, b = 4000 + cents, 2000 - 2 * cents
            actual = [
                ["A17", 2, f"{a // 100}.{a % 100:02}"],
                ["B02", 1, f"{b // 100}.{b % 100:02}"],
            ]
            decision = self.check({**self.replies["01"], "lines": actual})
            self.assertEqual(decision, "price" if abs(cents) > 5 else "match")

    def test_bad_input(self) -> None:
        record = self.replies["01"]
        for key in record:
            self.assertEqual(self.check({**record, key: None}), "incomplete")
        for qty in (True, False, 0, -1, 2.0, "2", None):
            bad = copy.deepcopy(record)
            bad["lines"][0][1] = qty
            self.assertEqual(self.check(bad), "incomplete")
        for price in ("40", "40.1", "NaN", 40.00, "-40.00", "4.0e1"):
            bad = copy.deepcopy(record)
            bad["lines"][0][2] = price
            self.assertEqual(self.check(bad), "incomplete")

    def test_whitespace_cannot_bypass_a_duplicate(self) -> None:
        duplicate = self.replies["12"]
        self.assertEqual(self.check(duplicate), "duplicate")
        for field in ("invoice", "po", "vendor", "currency"):
            for dirty in (" " + duplicate[field], duplicate[field] + "\u00a0"):
                self.assertEqual(self.check({**duplicate, field: dirty}), "incomplete")

    def test_duplicate_scope_and_read_only(self) -> None:
        record = self.replies["01"]
        before = copy.deepcopy(record)
        self.seen.add(("V-2", record["invoice"]))
        self.assertEqual(self.check(record), "match")
        self.seen.add(("V-7", record["invoice"]))
        self.assertEqual(self.check(record), "duplicate")
        self.assertEqual(record, before)


if __name__ == "__main__":
    unittest.main()
