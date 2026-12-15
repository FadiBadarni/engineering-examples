"""Compare two review rules on stored fictional invoice extractions. No posting logic."""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
MODELS = ("claude-fable-5-2", "claude-opus-5-5")
Row = dict[str, Any]


@dataclass(frozen=True)
class Item:
    sku: str
    quantity: int
    cents: int


def money(value: object) -> int:
    """The fixture uses positive line prices in two-decimal currencies."""
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,12}\.[0-9]{2}", value):
        raise ValueError("Missing or malformed amount")
    return int(value.replace(".", ""))


def line_items(rows: object) -> list[Item]:
    if not isinstance(rows, list) or not rows:
        raise ValueError("Missing item list")
    items: list[Item] = []
    for row in rows:
        if not isinstance(row, list) or len(row) != 3:
            raise ValueError("Invalid item")
        sku, qty, price = row
        if (
            not isinstance(sku, str)
            or not sku.strip()
            or type(qty) is not int
            or qty <= 0
        ):
            raise ValueError("Invalid quantity or product")
        items.append(Item(sku, qty, money(price)))
    return items


def within(printed: int, expected: int) -> bool:
    """Inclusive 50 basis points, relative to the order. No floating point."""
    return abs(printed - expected) * 200 <= expected


def extended(items: list[Item]) -> int:
    return sum(item.quantity * item.cents for item in items)


def quantities(items: list[Item]) -> Counter[str]:
    result: Counter[str] = Counter()
    for item in items:
        result[item.sku] += item.quantity
    return result


def review(
    invoice: object,
    orders: Mapping[str, Row],
    seen: set[tuple[str, str]],
    *,
    check_lines: bool,
) -> str:
    """Return the first reason to review, or 'match'. Same header checks for both rules."""
    if not isinstance(invoice, dict) or invoice.get("complete") is not True:
        return "incomplete"
    for key in ("vendor", "invoice", "po", "currency"):
        field = invoice.get(key)
        if not isinstance(field, str) or not field or field != field.strip():
            return "incomplete"
    try:
        net = money(invoice.get("net"))
    except ValueError:
        return "incomplete"
    if (invoice["vendor"], invoice["invoice"]) in seen:
        return "duplicate"
    order = orders.get(invoice["po"])
    if order is None or any(
        invoice[key] != order[key] for key in ("vendor", "currency")
    ):
        return "header"

    # A trusted order has one agreed unit price per item code.
    expected = line_items(order["lines"])
    if not within(net, extended(expected)):
        return "subtotal"
    if not check_lines:
        return "match"

    try:
        actual = line_items(invoice.get("lines"))
    except ValueError:
        return "incomplete"
    prices = {i.sku: i.cents for i in expected}
    if set(prices) != {i.sku for i in actual}:
        return "items"
    if quantities(actual) != quantities(expected):
        return "quantity"
    if any(not within(i.cents, prices[i.sku]) for i in actual):
        return "price"
    if extended(actual) != net:
        return "arithmetic"
    return "match"


def read(name: str) -> Row:
    value: object = json.loads((ROOT / name).read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise TypeError("Expected a JSON object")
    return value


def results(model: str) -> list[dict[str, str]]:
    data = read("fixtures.json")
    replies = read(model + ".json")
    if set(replies) != set(data["documents"]) or set(replies) != set(data["expected"]):
        raise ValueError("Inconsistent case IDs")
    seen = {(a, b) for a, b in data["seen"]}
    out: list[dict[str, str]] = []
    for key in sorted(replies):
        args = (replies[key], data["orders"], seen)
        out.append(
            {
                "case": key,
                "expected": data["expected"][key],
                "header": review(*args, check_lines=False),
                "lines": review(*args, check_lines=True),
            }
        )
    return out


def score(rows: list[dict[str, str]], rule: str) -> dict[str, int]:
    wanted = {r["case"] for r in rows if r["expected"] != "match"}
    held = {r["case"] for r in rows if r[rule] != "match"}
    return {
        "flagged": len(wanted & held),
        "missed": len(wanted - held),
        "extra_reviews": len(held - wanted),
        "valid_matches": len(rows) - len(wanted | held),
    }


if __name__ == "__main__":
    for model in MODELS:
        rows = results(model)
        print(model, len(rows), "documents")
        for rule in ("header", "lines"):
            print(rule, score(rows, rule))
        print(
            "Changes",
            [(r["case"], r["lines"]) for r in rows if r["lines"] != r["header"]],
        )
        print("Unexpected", [r for r in rows if r["lines"] != r["expected"]])
