"""HTTP through the ASGI app. Every case starts with an empty PostgreSQL table."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from time import monotonic, sleep
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import Engine, text

from booking import Base, create_app

TENANT = UUID(int=1)
SLOT = {
    "resource": str(UUID(int=10)),
    "start": "2030-04-09T10:00:00+03:00",
    "end": "2030-04-09T10:30:00+03:00",
}
OVERLAP = {**SLOT, "start": "2030-04-09T10:15:00+03:00"}


@pytest.fixture
def db(cluster: Engine) -> Iterator[Engine]:
    Base.metadata.create_all(cluster)
    yield cluster
    Base.metadata.drop_all(cluster)


@pytest.fixture
def api(db: Engine) -> Iterator[TestClient]:
    with TestClient(create_app(db, lambda: TENANT)) as client:
        yield client


def reserve(api: TestClient, key: str, slot: dict[str, str] = SLOT) -> Response:
    return api.post("/bookings", headers={"Idempotency-Key": key}, json=slot)


@pytest.mark.parametrize(
    ("guard", "key", "slot", "conflict", "saved"),
    [
        pytest.param(False, "b", OVERLAP, None, 2, id="control-no-guard"),
        pytest.param(True, "b", OVERLAP, "slot_taken", 1, id="overlap"),
        pytest.param(True, "a", SLOT, None, 1, id="same-key-retry"),
        pytest.param(True, "a", OVERLAP, "key_reused", 1, id="same-key-edit"),
    ],
)
def test_racing_requests(
    db: Engine,
    api: TestClient,
    guard: bool,
    key: str,
    slot: dict[str, str],
    conflict: str | None,
    saved: int,
) -> None:
    if not guard:
        with db.begin() as conn:
            conn.execute(text("ALTER TABLE booking DROP CONSTRAINT no_overlap"))

    # Queue both inserts at a PostgreSQL lock. No guessing which client runs faster.
    waiting = text("""
        SELECT count(*) FROM pg_locks
        WHERE relation = 'booking'::regclass AND mode = 'RowExclusiveLock' AND NOT granted
    """)
    with ThreadPoolExecutor(max_workers=2) as pool:
        with db.begin() as gate:
            gate.execute(text("LOCK TABLE booking IN SHARE MODE"))
            first = pool.submit(reserve, api, "a")
            second = pool.submit(reserve, api, key, slot)
            deadline = monotonic() + 10
            while gate.scalar(waiting) != 2:
                if monotonic() > deadline:
                    pytest.fail("Two writers never reached the database gate")
                sleep(0.01)
        responses = [first.result(), second.result()]

    assert sorted(r.status_code for r in responses) == [201, 409 if conflict else 201]
    if conflict:
        assert [r.json()["detail"] for r in responses if r.status_code == 409] == [conflict]
    with db.connect() as check:
        ids = [str(row) for row in check.scalars(text("SELECT id FROM booking"))]
    assert len(ids) == saved
    assert set(ids) == {r.json()["id"] for r in responses if r.status_code == 201}


def test_each_tenant_gets_its_own_receipt(api: TestClient, db: Engine) -> None:
    receipt = reserve(api, "a").json()
    path = f"/bookings/{receipt['id']}"
    with TestClient(create_app(db, lambda: UUID(int=2))) as other:
        assert other.get(path).status_code == other.delete(path).status_code == 404
        independent = reserve(other, "a")
        assert independent.status_code == 201
        assert independent.json()["id"] != receipt["id"]
        assert api.get(f"/bookings/{independent.json()['id']}").status_code == 404
    assert api.get(path).json()["cancelled"] is False


def test_adjacent_slots_and_other_resources(api: TestClient) -> None:
    assert reserve(api, "a").status_code == 201
    other = {**SLOT, "resource": str(UUID(int=11))}
    assert reserve(api, "a", other).json() == {"detail": "key_reused"}
    assert reserve(api, "b", other).status_code == 201
    adjacent = {**SLOT, "start": SLOT["end"], "end": "2030-04-09T11:00:00+03:00"}
    assert reserve(api, "c", adjacent).status_code == 201


def test_cancellation_does_not_forget_a_receipt(api: TestClient) -> None:
    original = reserve(api, "a")
    path = f"/bookings/{original.json()['id']}"
    assert reserve(api, "b").status_code == 409
    assert api.delete(path).status_code == 204
    assert api.delete(path).status_code == 204
    retry = reserve(api, "a")
    assert retry.status_code == original.status_code == 201
    assert retry.json() == original.json()
    assert api.get(path).json()["cancelled"] is True
    assert reserve(api, "a", OVERLAP).status_code == 409
    assert reserve(api, "b").status_code == 201


def test_validates_times_and_rejects_tenant_injection(api: TestClient) -> None:
    assert api.post("/bookings", json=SLOT).status_code == 422
    assert reserve(api, " ").status_code == 422
    assert reserve(api, "a", {**SLOT, "tenant": str(UUID(int=2))}).status_code == 422
    assert reserve(api, "a", {**SLOT, "start": "2030-04-09T10:00:00"}).status_code == 422
    assert reserve(api, "a", {**SLOT, "end": SLOT["start"]}).status_code == 422


def test_timestamps_must_fit_after_utc_conversion(api: TestClient, db: Engine) -> None:
    for field, timestamp in (
        ("start", "0001-01-01T00:00:00+03:00"),
        ("end", "9999-12-31T23:59:59-03:00"),
    ):
        result = reserve(api, "a", {**SLOT, field: timestamp})
        assert result.status_code == 422
        assert "supported UTC range" in result.json()["detail"][0]["msg"]
    with db.connect() as check:
        assert check.scalar(text("SELECT count(*) FROM booking")) == 0


def test_equivalent_timezones_recover_the_original_receipt(api: TestClient) -> None:
    original = reserve(api, "a")
    assert original.status_code == 201
    utc = {**SLOT, "start": "2030-04-09T07:00:00Z", "end": "2030-04-09T07:30:00Z"}
    assert reserve(api, "a", utc).json() == original.json()
