# Review rules for the fictional invoices

Each invoice is a separate example. The two purchase orders and the list of previously recorded invoices stay fixed throughout the comparison.

## Header checks

1. Flag a missing page, a missing net subtotal or an invalid identifier. Identifiers are case-sensitive and cannot have leading or trailing whitespace.
2. Check the invoice number against the vendor’s prior records. A different vendor may reuse the number.
3. Find the purchase order and match its vendor and currency.
4. Compare the printed net subtotal with the value of the order. A difference of exactly 0.50% in either direction is allowed. Tax and shipping are excluded.

## Line checks

1. Require the same product codes and total units per code. Several lines may supply one ordered quantity.
2. Compare each unit price with the agreed price for that product. Apply the same 0.50% tolerance independently to each price.
3. Require the sum of all line amounts to equal the printed net subtotal exactly.

Prices and subtotals in the extracted records are nonnegative decimal strings with two fractional digits. Quantities are positive integers. Never infer a missing amount from the order. Return the first review reason or a match. No payment is made.
