# Engineering examples

## [The invoice and the order both say €100. What changed?](invoice-review/)

| Product | Ordered | Billed |
| --- | ---: | ---: |
| A17 at €40 | 2 | 1 |
| B02 at €20 | 1 | 3 |

Both models read the quantities correctly. A check on the subtotal let this invoice through. Comparing the quantities by product caught the substitution.

Across 18 fictional invoices, five of the eleven cases marked for review passed the header checks. Comparing the lines caught all five and left the seven valid cases alone. The labels and examples were designed together to test the rules.

Run `python invoice-review/review.py` with Python 3.12. The replay uses saved extractions and needs no API key. [Inspect the inputs](invoice-review/fixtures.json) or [compare the two rules](invoice-review/review.py).

## [Two customers try to book the same time. Who gets the slot?](booking-api/)

The test holds both requests at the database until both inserts are waiting. With the overlap rule removed, both customers got a booking. With the rule in place, one got a booking and the other got a conflict.

A retry after a lost response is a different case. Two identical requests with the same key got the same booking ID. After cancellation the original ID still resolves, and a late retry leaves the slot free.

[Run the PostgreSQL test](booking-api/#reproduce) or [see how the two requests meet](booking-api/test_booking.py). The tests use a temporary local database and in-process HTTP requests.

## [Can a single byte make a degree disappear?](pdf-roles/)

A Java check runs Poppler against my public CV and a one-byte control. The two pages render identically. The control loses eight text runs from the document’s structural reading, even though both commands return success.

## How these examples were made

The invoice and booking examples use fictional data. The PDF check uses my published CV. Codex assisted with the design, implementation, tests and documentation. Claude Fable 5.2 and Claude Opus 5.5 each extracted the invoice text into structured fields without seeing the orders or expected decisions. The [invoice notes](invoice-review/#how-this-was-built) describe what the comparison can establish.
