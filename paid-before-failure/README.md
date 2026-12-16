# Why did the reminder arrive after the receipt?

A customer pays a $45 invoice. The worker sees the payment first and requests a receipt. Then a failure from an earlier attempt arrives. Its event ID is new. Should the worker ask the customer to pay again?

Here is the first part of a replay with a fictional customer. Both workers keep a record of processed events.

| Notification seen | Invoice now | Check event ID | Also check the invoice |
| --- | --- | --- | --- |
| Payment succeeded | Paid | Request receipt, set Paying | Request receipt, set Paying |
| First attempt failed | Paid | Request reminder, set Failed | Skip the obsolete failure |
| Same failure again | Paid | Skip duplicate | Skip duplicate |

An event ID answers “Have I processed this notification?” The invoice answers “Does the customer still need this reminder?”

## Run it locally

Use Node 24 or newer with npm. Install once, then run offline. No keys or accounts are needed.

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm run replay
```

The last command prints two contrasting traces and writes `replay.json` with every decision. The [recorder](src/capture.ts) calls the Loops Node SDK 8.1.0, intercepts its HTTP requests in memory and returns simulated success responses. It checks the destination, route and fictional address. No email was sent and no contact changed.

## Would simply turning reminders off pass?

No. The business rule here is to request one reminder on the first failed attempt if it is still current, start a follow-up sequence, and request one receipt on payment. Once the second attempt has happened, the original reminder is too late even if the invoice remains open.

| What the worker requested | Event ID only | Recheck before each action |
| --- | ---: | ---: |
| First reminder while due, out of 70 | 70 | 70 |
| First reminder after a retry but before payment, out of 84 | 84 | 0 |
| First reminder after payment, out of 126 | 126 | 0 |
| Last contact status write says Failed, out of 280 | 63 | 0 |
| Exactly one receipt request, out of 280 | 280 | 280 |

These are counts of deliberately constructed histories. They say nothing about how often real customers see a problem. The last two rows describe the same histories as the first three rows.

## Where 280 comes from

[Stripe does not guarantee event delivery order](https://docs.stripe.com/webhooks#event-ordering). In this fixture the first payment attempt has already failed. A second failure and then payment take place. Both can fall in the same second. The order of delivery can differ from the order of those transitions.

- A is the first failure, B the second failure and C the payment. Each arrives twice, producing 90 distinct delivery orders.
- For each order, place the second failure no later than the first B and payment no later than the first C. Put the failure before payment, allowing both to occur before the same delivery. [The generator](src/replay.ts) gives 280 histories including 90 in which the invoice is paid before the queue starts draining.
- In that already-paid subset, the first A follows the first C in 45 of 90 orders. Those 45 end with a Failed write under the event-ID rule. The second C is a duplicate and cannot undo it.

The [baseline](src/handler.ts) models the first-attempt and contact updates in the [Loops payment email guide](https://loops.so/resources/stripe-payment-emails#turn-one-email-into-a-dunning-sequence), with simplified payloads. This experiment concerns application logic a developer might write. It does not exercise the hosted Stripe integration, provider-side deduplication or a live workflow.

## Where the second approach still fails

[The tests](test/ordering.test.ts) include counterexamples.

- Payment **between the final read and the request** can still produce a late reminder. A second read blocks the follow-up event. It cannot recall the first request.
- **Two invoices for one contact** can disagree. Marking a customer as paying for one invoice says nothing about the other one. A production service needs a rule for the whole account or a separate sequence per invoice.
- SQLite holds an operation record per account, invoice and action, separate from incoming event IDs. A crash before recording success can leave an uncertain outcome. Reopening the database returns `review` for that action. There is no automatic reconciliation here.

The replay uses one serial worker, verified input as an assumption, a single currency, one invoice and an authoritative read between deliveries. It does not test signature validation, refunds, concurrent workers, provider latency or delivery. See the [separate receipt experiment](../retry-window/) for a lost reply and a delayed retry.

Built with Codex assistance using original code and fictional data.
