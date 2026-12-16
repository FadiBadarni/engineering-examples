import { createHash } from "node:crypto";
import type { DocumentReference, Firestore } from "@google-cloud/firestore";
import { ConflictException, NotFoundException } from "@nestjs/common";

export type Take = { take: string; previous: number; digest: string };
export type Feedback = { event: string; score: number };
export type Selection = { job: string; revision: number; take: string };
export type View = Selection & { score: number | null };
type Job = Take & { feedback?: Feedback };
type Receipt = { job: string; score: number };

export class Attempts {
  constructor(private readonly db: Firestore) {}

  private head(learner: string, lesson: string) {
    return this.db.doc(`learners/${learner}/lessons/${lesson}`) as DocumentReference<Selection>;
  }

  private job(id: string) {
    return this.db.doc(`jobs/${id}`) as DocumentReference<Job>;
  }

  start(learner: string, lesson: string, input: Take): Promise<Selection> {
    const head = this.head(learner, lesson);
    const key = JSON.stringify([learner, lesson, input.take]);
    const job = createHash("sha256").update(key).digest("hex");
    const ref = this.job(job);
    const selection = { job, revision: input.previous + 1, take: input.take };
    return this.db.runTransaction(async (tx) => {
      const saved = (await tx.get(ref)).data();
      // A lost acknowledgement can be retried even after a later retake.
      if (saved) {
        if (saved.digest !== input.digest || saved.previous !== input.previous) {
          throw new ConflictException("Take already bound to another request");
        }
        return selection;
      }
      const previous = (await tx.get(head)).data()?.revision ?? 0;
      if (previous !== input.previous) throw new ConflictException("Refresh current revision");
      tx.create(ref, input);
      tx.set(head, selection);
      return selection;
    });
  }

  complete(job: string, feedback: Feedback) {
    const ref = this.job(job);
    const receipt = this.db.doc(`events/${feedback.event}`) as DocumentReference<Receipt>;
    return this.db.runTransaction(async (tx) => {
      const saved = (await tx.get(ref)).data();
      if (!saved) throw new NotFoundException("Unknown job");
      const seen = (await tx.get(receipt)).data();
      if (seen) {
        if (seen.job !== job || seen.score !== feedback.score) {
          throw new ConflictException("Event ID reused");
        }
        return { replay: true };
      }
      if (saved.feedback) throw new ConflictException("Job already scored");
      // No write to the current selection, even when this is the latest job.
      tx.create(receipt, { job, score: feedback.score });
      tx.update(ref, { feedback });
      return { replay: false };
    });
  }

  current(learner: string, lesson: string): Promise<View> {
    return this.db.runTransaction(
      async (tx) => {
        const head = (await tx.get(this.head(learner, lesson))).data();
        if (!head) throw new NotFoundException("No attempts yet");
        const job = (await tx.get(this.job(head.job))).data();
        if (!job) throw Error("Missing selected job");
        return { ...head, score: job.feedback?.score ?? null };
      },
      { readOnly: true },
    );
  }
}
