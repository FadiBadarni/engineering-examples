# Which recording earned that score?

A learner records A, immediately tries B, then sees B score 94. A’s slower result arrives with 71. Even a system that drops every duplicate can now show **71 beside B**. Both messages were genuine.

## Follow a single retry

Two scores arrive for different takes. The second notification for A is the only duplicate.

| Event | Selected take | Ignore duplicate IDs | Read the selected take |
| --- | --- | --- | --- |
| Start A, then B | B | Pending | Pending |
| B scores 94 | B | 94 | 94 |
| A scores 71 | B | **71** | 94 |
| Start C | C | Pending | Pending |
| C scores 0 | C | 0 | 0 |
| A’s 71 arrives again | C | 0 | 0 |

Checking only the last row would miss the error. This sequence is `ABbaCca` in the tests. Uppercase letters start recordings and lowercase letters deliver results.

## All 45 delivery orders

[The generator](test/orders.ts) interleaves three starts in order (A, B, C), their results (71, 94, 0) and one repeated delivery of A’s result. Each result must follow its own start. That leaves 45 distinct sequences of seven steps. After each step, the expected score is either the selected take’s score or `null` while waiting.

| Firestore emulator experiment | Orders ever wrong | Orders ending wrong |
| --- | ---: | ---: |
| Write every result to the lesson | 44 / 45 | 25 / 45 |
| Skip previously seen event IDs | 40 / 45 | 17 / 45 |
| Store feedback on its own recording | 0 / 45 | 0 / 45 |

[The controls](test/attempts.test.ts) write directly to Firestore. The third row exercises [NestJS over HTTP](src/http.ts) and checks the selection, revision and score on all **315 reads**. Counts describe these synthetic orders only.

## What changes

1. A learner posts `{take, previous, digest}`. [A transaction](src/attempts.ts) checks the previous revision and advances the learner’s selection. The authenticated learner, lesson and take ID identify one job. An exact retry returns its original acknowledgement. A different digest or a stale revision gets HTTP 409. The caller refreshes and decides which take to keep.
2. A worker submits `{event, score}` to one job. The transaction binds the global event ID to the job and an integer from 0 through 100. Exact replay succeeds. Changing a result or reusing an event on another job gets 409. An older job can finish without writing to the selection.
3. Reading a lesson costs two document reads in one snapshot. [The player](src/player.ts) clears the score on record. Only the latest recording’s acknowledgement can select a job, and an older pending response cannot clear a finished score.

## Reproduce

Use Node 24.12+ and Java 21+ with `JAVA_HOME` set. In this directory, create `.local/` and save Google’s [Firestore emulator 1.22.0](https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar) there under its original filename.

```sh
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/
npm run check
```

[The runner](scripts/verify.ts) checks the JAR’s SHA-256 before launch. The tests start fresh services on loopback and shut them down. No credentials are needed. Separate race tests issue concurrent HTTP requests for the same revision, conflicting scores and one event ID shared by two learners.

Independent study built and tested with Codex assistance. Identities, audio digests and scores are fictional. One trusted worker can score any existing job. The study assumes immutable recordings, retained receipts, one terminal score per take and explicit resolution of concurrent starts. It omits audio processing, identity verification, worker dispatch, deployment and load testing.
