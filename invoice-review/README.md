# The total matched. The order didn’t.

A purchase order calls for two A17 units at €40 and one B02 at €20. Invoice RN-03 bills for one A17 and three B02 units. Each document totals €100. Both text extractors read the quantities correctly. A review based on the total still passed the invoice.

## Replay the comparison

Use Python 3.12 or later in this directory. The replay uses only the standard library and makes no external calls.

```sh
python review.py
python -m unittest -v
```

| Check on 18 fictional invoices | Correctly flagged | Missed | Unnecessary reviews | Correct matches |
| --- | ---: | ---: | ---: | ---: |
| Header and subtotal | 6 | 5 | 0 | 7 |
| Also compare line items | 11 | 0 | 0 | 7 |

Each rule in [review.py](review.py) checks whether the extraction marks the document as complete, the vendor and currency agree with a known order, the invoice number appears in that vendor’s prior records, and the printed net amount is within 0.50% of the order. Both allow a difference exactly on the boundary. These are example assumptions.

The second check also compares product codes, quantities and unit prices. It permits splitting the quantity across rows. The printed subtotal must match line arithmetic exactly. Both rules produce a review reason or a match. Neither approves or executes a payment.

## The five invoices that passed the header checks

| Case | What passed the header check |
| --- | --- |
| 03 | Different quantities offset each other. |
| 05 | One price rose from €40.00 to €40.21. The invoice subtotal exceeded the order by 0.42%, but that item's price rose 0.525%. |
| 08 | A similar-looking code, B0Z, took the place of B02. |
| 09 | The printed net amount exceeded the row sum by two cents. |
| 10 | A price increase and a discount canceled each other out. |

## How this was built

The [fixtures](fixtures.json) contain two made-up orders, 18 plain-text invoices and review labels written before extraction. The two models each received the [extraction instructions](extraction.txt), a newline, and only the JSON object under `documents`. Neither saw the orders, [rules](policy.md), previous invoice record or labels. Each processed all 18 documents in one batch on 15 December 2026. The [Fable 5.2](claude-fable-5-2.json) and [Opus 5.5](claude-opus-5-5.json) outputs were stored as parsed JSON. They matched, including Arabic-Indic digits, decimal commas, split rows and a missing page. The table counts each case once. Each invoice is compared against the same prior record. The examples do not form a sequence of new postings.

The exercise was developed with Codex. The documents, labels and checks were designed together to reveal specific mistakes. This is a regression suite, with no held-out estimate of model quality. Matching extractions can share an error. A real pilot would need independently adjudicated invoices, source-image evidence and an explicit policy for credit notes, taxes, rounding and partial shipments. The next comparison would measure misses and review volume on the same unseen sample.
