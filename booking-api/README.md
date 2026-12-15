# Two clients, one appointment

What if a phone loses the response just after a reservation commits? The client can retry the same request to recover its booking ID. A second customer asking for an overlapping appointment gets a conflict.

This independent FastAPI sample uses fictional schedules in Bahrain time (UTC+03:00). [The API](booking.py) uses SQLAlchemy and PostgreSQL. [The tests](test_booking.py) call the HTTP endpoints through FastAPI’s in-process ASGI client. No external service or existing database is needed.

## Reproduce

Use Python 3.12 and PostgreSQL 18 with `btree_gist`. Run as a non-root user with `pg_ctl` and `initdb` on PATH. In a fresh Python environment, from this directory, run

```sh
python -m pip install -r requirements.txt
python -B -m pytest -v
python -B -m ruff check --no-cache .
python -B -m mypy --strict .
```

The [fixture](conftest.py) creates a temporary cluster on `127.0.0.1` with a per-run password. It takes no database URL, checks the server’s data directory before creating anything in it and removes the cluster after shutdown. The HTTP client opens no listening port.

## Write contract

`POST /bookings` requires an `Idempotency-Key` header. For example, with key `visit-17` the body could be

```json
{
  "resource": "00000000-0000-0000-0000-00000000000a",
  "start": "2030-04-09T10:00:00+03:00",
  "end": "2030-04-09T10:30:00+03:00"
}
```

The API rejects missing time zones, instants outside Python’s UTC range and intervals of zero or negative duration. A successful key belongs to one tenant. A retry compares the resource and both instants, so equivalent timestamps with different UTC offsets produce the same receipt. A rejected insert leaves a new key available. PostgreSQL excludes overlapping active bookings per tenant and resource. Each interval excludes its end, so a 10:30 appointment can follow the one above.

`GET /bookings/{id}` returns current state. `DELETE /bookings/{id}` frees the slot and retains the receipt. Replaying a cancelled request returns its original ID without rebooking. Unknown and cross-tenant IDs both return 404.

## Concurrent writes

A test-only table lock holds both writes until PostgreSQL reports two waiting writers. Releasing it allows either request to win. Each test checks the HTTP results and persisted booking IDs. The control removes only the overlap constraint from a fresh table.

| Two pending requests | HTTP responses | Stored bookings |
| --- | --- | ---: |
| Overlap, different keys, control | 201, 201 | 2 |
| Overlap, different keys | 201, 409 `slot_taken` | 1 |
| Same key and body | 201, 201, same ID | 1 |
| Same key, changed times | 201, 409 `key_reused` | 1 |

**Measured on Python 3.12.10 and PostgreSQL 18.4.** All ten tests passed. Running `python -B -m pytest -q -k racing_requests` 25 times against fresh clusters reproduced these four outcomes in every run, covering 100 pairs of requests. This checks correctness under contention. It does not measure throughput.

## Boundaries

The host supplies the authenticated tenant. Tests inject two fixed identities. The sample assumes PostgreSQL `READ COMMITTED` and one unit of capacity per resource. It omits login, resource ownership provisioning and a key-retention policy. An application would define those before deployment.
