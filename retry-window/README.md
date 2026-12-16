# Can one booking send two receipts?

A receipt worker restarts after three days. Its database says it tried to send a receipt. There is no reply ID. The request could have been lost on the way out, or the provider could have accepted the email and lost the reply on the way back.

Open [the offline report](report.html) and compare **Request lost** with **Reply lost**. Both leave the same evidence in SQLite. The simulated provider has accepted zero messages in one case and one in the other. The worker cannot tell which occurred.

[Stripe documents automatic retries for up to three days and manual replays through the CLI for up to 30 days](https://docs.stripe.com/webhooks#automatic-retries). [Resend documents a 24-hour lifetime for a send key](https://resend.com/docs/dashboard/emails/idempotency-keys). Those two intervals motivated this experiment. Neither provider received any requests.

## Reproduce

Use Node 24 or newer with npm. Tested with Node 25.8.1 on Windows. The first step installs the pinned dependency tree. The experiments run offline.

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm run report
```

The report command regenerates a standalone [HTML comparison](report.html) and [100 JSON records](results.json). The [report test](test/report.test.ts) checks each recorded transition, the embedded data and the script digest. No account, API key, service or database setup is needed.

## What changed the result

Each row covers 25 chosen schedules for a single fictional booking. The numbers count cases. They cannot estimate how often an incident occurs in real traffic.

| What survives a restart | One accepted, completed | More than one accepted | None accepted, marked complete | Needs review |
| --- | ---: | ---: | ---: | ---: |
| [A provider key](example/key.ts) | 19 | 6 | 0 | 0 |
| [A done flag set before sending](example/early.ts) | 17 | 0 | 8 | 0 |
| [A saved reply ID](example/ledger.ts) | 22 | 3 | 0 | 0 |
| [An attempt record and a time limit](example/guard.ts) | 13 | 0 | 0 | 12 |

Saving the reply handles a lost acknowledgement after the ID was committed. It cannot help when the reply never reaches the worker. The fourth handler records the attempt first and stops automatic resends one minute before expiry. Of its 12 cases sent to review, six had already been accepted and six had never arrived. Resolution needs independent evidence such as a provider record that can be matched to the booking. The experiment stops at that decision.

### One millisecond that changes the outcome

The comparison above assumes an instantaneous retry. In [two separate checks](test/transit.test.ts), the worker starts 60,001 milliseconds before expiry. A 60,001 ms transit puts the request exactly at the cutoff and the emulator reuses the original ID. A 60,002 ms transit produces a second ID. The one-minute margin is illustrative. The exact comparison at the boundary is an observation about [the emulator](https://github.com/vercel-labs/emulate/tree/main/packages/%40emulators/resend) at version 0.15.0, with no inference about a live provider.

## How the experiment works

- [The driver](src/run.ts) creates a private temporary SQLite database and an in-memory mailbox for each schedule. A fresh Node worker thread handles each delivery. The driver can interrupt before the request reaches the mailbox, after acceptance but before the reply, or after completion but before acknowledgement. A retry reopens the same file.
- The [provider adapter](src/provider.ts) runs the Resend emulator through an in-process HTTP request and counts stored message IDs. Acceptance is measured independently of what the worker reports. Inbox delivery, bounces and actual Stripe deliveries are outside this test.
- The [schedule](src/types.ts) includes one uninterrupted run and eight retry delays at each of the three interruption points. Each run has at most two deliveries. A replay always uses the same event, tenant, booking and payload. The [persistence tests](test/persistence.test.ts) separately check booking identity, including the tenant.
- The workers run sequentially. This leaves concurrent consumers, machine failures, file loss, live network timing and message changes untested. A universally constant key can look correct with a single booking. [The example key](src/key.ts) uses the tenant and booking, with an explicit purpose and version.

## Try a different handler

A trusted local module can export a default async function matching [Handler](src/types.ts). Use the supplied `nowMs` for decisions. The worker’s system clock and SQLite’s built-in time do not advance with the simulated provider. Await at most one `sendReceipt(key)` per delivery, close transactions before returning, and return `complete`, `retry` or `review`. Workers execute ordinary local code with filesystem access. Use only code you trust.

```sh
npm run build
node dist/src/cli.js check ledger
node dist/src/cli.js check --fixture ./dist/example/guard.js
```

The check prints a JSON array. Exit 0 means every run finished with a single acceptance. Exit 1 means a duplicate or a missing acceptance was recorded. Exit 2 means review or another unresolved result remains. Exit 3 reports an invalid invocation or a fixture error. The two examples above intentionally exit 1 and 2.

Built with Codex assistance using original examples and fictional data.
