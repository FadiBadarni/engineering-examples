import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Firestore } from "@google-cloud/firestore";
import { Attempts, type Selection, type View } from "../src/attempts";
import { type Principal, serve } from "../src/http";
import { Player } from "../src/player";
import { orders } from "./orders";

const projectId = "demo-attempt-feedback";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^127\.0\.0\.1:[1-9]\d{0,4}$/);
const db = new Firestore({ projectId });
const first = randomUUID(),
  second = randomUUID(),
  worker = randomUUID();
const identities = new Map<string, Principal>([
  [first, { role: "learner", id: "learner-one" }],
  [second, { role: "learner", id: "learner-two" }],
  [worker, { role: "worker" }],
]);
let app: Awaited<ReturnType<typeof serve>>;
let url: string;
before(async () => {
  app = await serve(new Attempts(db), (token) => identities.get(token));
  url = await app.getUrl();
});
after(async () => {
  await app?.close();
  await db.terminate();
});

async function call(method: string, path: string, actor: string, body?: unknown) {
  const res = await fetch(url + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(actor ? { authorization: `Bearer ${actor}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: (await res.json()) as unknown };
}
type Reply = Awaited<ReturnType<typeof call>>;
async function ok<T>(response: Promise<Reply>): Promise<T> {
  const { status, data } = await response;
  assert.equal(status, 200, JSON.stringify(data));
  return data as T;
}
const recording = (take: string, previous: number) => ({
  take,
  previous,
  digest: createHash("sha256").update(take).digest("hex"),
});
const post = (lesson: string, body: unknown, token: string = first) =>
  call("POST", `/lessons/${lesson}/takes`, token, body);
const start = (lesson: string, take: string, previous: number, token: string = first) =>
  ok<Selection>(post(lesson, recording(take, previous), token));
const get = (lesson: string, token: string = first) =>
  call("GET", `/lessons/${lesson}/current`, token);
const read = (lesson: string, token: string = first) => ok<View>(get(lesson, token));
const put = (job: string, event: string, score: unknown, token: string = worker) =>
  call("PUT", `/jobs/${job}/feedback`, token, { event, score });

const scores = new Map([
  ["a", 71],
  ["b", 94],
  ["c", 0],
]);
const schedules = [...orders()];

test("controls: even ignoring duplicate event IDs can attach a score to the wrong take", async () => {
  assert.equal(new Set(schedules).size, 45);
  const wrong = { last: { any: 0, final: 0 }, dedup: { any: 0, final: 0 } };
  for (const [index, sequence] of schedules.entries()) {
    const lesson = db.doc(`baseline/case-${index}`);
    const seen = new Set<string>();
    const mismatch = { last: false, dedup: false };
    let expected: number | null = null;
    let selected = "";
    for (const step of sequence) {
      const take = step.toLowerCase();
      if (take !== step) {
        selected = take;
        expected = null;
        await lesson.set({ take, last: null, dedup: null });
      } else {
        const score = scores.get(take);
        assert(score !== undefined);
        if (selected === take) expected = score;
        await lesson.update({ last: score, ...(seen.has(take) ? {} : { dedup: score }) });
        seen.add(take);
      }
      const current = await lesson.get();
      for (const variant of ["last", "dedup"] as const) {
        mismatch[variant] ||= current.get(variant) !== expected;
      }
    }
    const end = await lesson.get();
    for (const variant of ["last", "dedup"] as const) {
      if (mismatch[variant]) wrong[variant].any++;
      if (end.get(variant) !== scores.get("c")) wrong[variant].final++;
    }
  }
  console.log({ schedules: schedules.length, wrong });
  assert.deepEqual(wrong.last, { any: 44, final: 25 });
  assert.deepEqual(wrong.dedup, { any: 40, final: 17 });
});

test("job-bound feedback: every intermediate GET matches the selected recording", async () => {
  let checked = 0;
  for (const [index, sequence] of schedules.entries()) {
    const lesson = `order-${index}`;
    const issued = new Map<string, Selection>();
    const delivered = new Set<string>();
    let selected: Selection | undefined;
    for (const step of sequence) {
      const take = step.toLowerCase();
      if (step !== take) {
        const previous = issued.size;
        selected = await start(lesson, take, previous);
        assert.equal(selected.take, take);
        assert.equal(selected.revision, previous + 1);
        issued.set(take, selected);
      } else {
        const submission = issued.get(take);
        assert(submission);
        const reply = await ok(put(submission.job, `${lesson}-${take}`, scores.get(take)));
        assert.deepEqual(reply, { replay: delivered.has(take) });
        delivered.add(take);
      }
      assert(selected);
      const score = delivered.has(selected.take) ? scores.get(selected.take) : null;
      assert.deepEqual(await read(lesson), { ...selected, score }, `${sequence} at ${step}`);
      checked++;
    }
  }
  assert.equal(checked, 315);
  console.log({ checked });
});

test("a retry returns the original acknowledgement and preserves a newer selection", async () => {
  const take = recording("same", 0);
  const saved = await start("replay", "same", 0);
  const current = await start("replay", "next", 1);
  assert.deepEqual(await start("replay", "same", 0), saved);
  assert.equal((await post("replay", { ...take, digest: "1".repeat(64) })).status, 409);
  assert.equal((await post("replay", { ...take, previous: 2 })).status, 409);
  assert.equal((await post("replay", recording("delayed", 0))).status, 409);
  assert.deepEqual(await read("replay"), { ...current, score: null });
});

test("a late HTTP response cannot revive another take or hide a zero", async () => {
  const player = new Player();
  const firstAck = player.record();
  const a = await start("display", "older", 0);
  await ok(put(a.job, "display-a", 95));
  const old = await read("display");
  const secondAck = player.record();
  player.receive(old);
  assert.equal(player.view, null);
  const b = await start("display", "newer", 1);
  const pending = await read("display");
  await ok(put(b.job, "display-b", 0));
  const done = await read("display");
  secondAck(b);
  player.receive(old);
  assert.deepEqual(player.view, pending);
  player.receive(done);
  assert.deepEqual(player.view, { ...b, score: 0 });
  firstAck(a);
  secondAck(b);
  player.receive(old);
  player.receive(pending);
  assert.deepEqual(player.view, done);
});

test("a replayed start and a late result racing a retake leave the new take pending", async () => {
  const a = await start("handoff", "first", 0);
  const [again, , b] = await Promise.all([
    start("handoff", "first", 0),
    ok(put(a.job, "previous", 51)),
    start("handoff", "second", 1),
  ]);
  assert.deepEqual(again, a);
  assert.deepEqual(await read("handoff"), { ...b, score: null });
  assert.equal((await db.doc(`jobs/${a.job}`).get()).get("feedback.score"), 51);
});

test("worker retries preserve the binding between a job, event and score", async () => {
  const a = await start("receipts", "first", 0);
  const b = await start("receipts", "next", 1);
  assert.equal((await put("0".repeat(64), "replay", 42)).status, 404);
  assert.deepEqual(await ok(put(a.job, "replay", 42)), { replay: false });
  assert.deepEqual(await ok(put(a.job, "replay", 42)), { replay: true });
  for (const request of [
    put(a.job, "replay", 1),
    put(a.job, "edited", 42),
    put(b.job, "replay", 42),
  ]) {
    assert.equal((await request).status, 409);
  }
  assert.deepEqual((await db.doc(`jobs/${a.job}`).get()).get("feedback"), {
    event: "replay",
    score: 42,
  });
  assert.deepEqual(await read("receipts"), { ...b, score: null });
  assert.deepEqual(await ok(put(b.job, "edited", 99)), { replay: false });
});

test("identical take IDs stay separate by learner and lesson", async () => {
  const a = await start("reading", "shared", 0);
  assert.equal((await get("reading", second)).status, 404);
  const b = await start("reading", "shared", 0, second);
  const c = await start("writing", "shared", 0);
  assert.equal(new Set([a.job, b.job, c.job]).size, 3);
  await ok(put(a.job, "isolated", 84));
  assert.deepEqual(await read("reading"), { ...a, score: 84 });
  assert.deepEqual(await read("reading", second), { ...b, score: null });
  assert.deepEqual(await read("writing"), { ...c, score: null });
});

test("anonymous, wrong-role and owner override requests fail without writes", async () => {
  const data = recording("one", 0);
  for (const token of ["", randomUUID()]) {
    assert.equal((await post("guard", data, token)).status, 401);
    assert.equal((await get("guard", token)).status, 401);
  }
  assert.equal((await post("guard", data, worker)).status, 403);
  assert.equal((await get("guard", worker)).status, 403);
  assert.equal((await post("guard", { ...data, learner: "learner-two" })).status, 400);
  assert.equal((await get("guard")).status, 404);
  const a = await start("guard", "one", 0);
  for (const token of [first, second])
    assert.equal((await put(a.job, "guarded", 1, token)).status, 403);
  identities.delete(second);
  try {
    assert.equal((await get("reading", second)).status, 401);
  } finally {
    identities.set(second, { role: "learner", id: "learner-two" });
  }
  assert.deepEqual(await read("guard"), { ...a, score: null });
});

test("invalid inputs leave the revision and the event ID available", async () => {
  const take = recording("take", 0);
  for (const input of [
    [],
    {},
    { ...take, take: "a/b" },
    { ...take, digest: "missing" },
    { ...take, previous: -1 },
    { ...take, previous: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal((await post("inputs", input)).status, 400);
  }
  const job = await start("inputs", "take", 0);
  for (const score of [undefined, null, false, "0", {}, [], 0.5, -1, 101, Number.MAX_VALUE]) {
    assert.equal((await put(job.job, "valid", score)).status, 400);
  }
  assert.equal((await put(job.job, "bad/id", 99)).status, 400);
  assert.deepEqual(await read("inputs"), { ...job, score: null });
  await ok(put(job.job, "valid", 100));
  assert.deepEqual(await read("inputs"), { ...job, score: 100 });
});

test("two concurrent starts from one revision produce one winner", async () => {
  const [left, right] = await Promise.all([
    post("race", recording("one", 0)),
    post("race", recording("two", 0)),
  ]);
  assert.deepEqual([left.status, right.status].sort(), [200, 409]);
  const winner = (left.status === 200 ? left.data : right.data) as Selection;
  assert.deepEqual(await read("race"), { ...winner, score: null });
  const [a, b] = await Promise.all([start("race", "next", 1), start("race", "next", 1)]);
  assert.deepEqual(a, b);
  assert.equal(a.revision, 2);
});

test("parallel duplicate and contradictory completions commit one receipt per take", async () => {
  const a = await start("parallel", "one", 0);
  const attempt = () => ok<{ replay: boolean }>(put(a.job, "twice", 71));
  const duplicates = await Promise.all([attempt(), attempt()]);
  assert.deepEqual(duplicates.map((v) => v.replay).sort(), [false, true]);
  const b = await start("parallel", "two", 1);
  const [x, y] = await Promise.all([put(b.job, "left", 11), put(b.job, "right", 22)]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409]);
  assert.deepEqual(await read("parallel"), { ...b, score: x.status === 200 ? 11 : 22 });
  const losingEvent = x.status === 200 ? "right" : "left";
  assert.equal((await db.doc(`events/${losingEvent}`).get()).exists, false);
});

test("one simultaneous event ID cannot score two different learners", async () => {
  const a = await start("cross", "one", 0);
  const b = await start("cross", "one", 0, second);
  const [x, y] = await Promise.all([put(a.job, "collision", 77), put(b.job, "collision", 77)]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409]);
  assert.equal((await read("cross")).score, x.status === 200 ? 77 : null);
  assert.equal((await read("cross", second)).score, y.status === 200 ? 77 : null);
});
