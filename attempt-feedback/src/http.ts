import "reflect-metadata";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Module,
  Param,
  Post,
  Put,
  UnauthorizedException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Attempts } from "./attempts";

export type Principal = { role: "learner"; id: string } | { role: "worker" };
type Identify = (token: string) => Principal | undefined;

function fields(body: unknown, expected: string[]): Record<string, unknown> {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(body, key))
  ) {
    throw new BadRequestException("Unexpected payload");
  }
  return body as Record<string, unknown>;
}

function id(value: unknown, pattern = /^[a-z][a-z0-9-]{0,47}$/): string {
  if (typeof value !== "string" || !pattern.test(value))
    throw new BadRequestException("Invalid ID");
  return value;
}

function integer(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new BadRequestException("Integer out of range");
  }
  return value;
}

const hex = /^[a-f0-9]{64}$/;

@Controller()
class LessonApi {
  constructor(
    @Inject(Attempts) private readonly attempts: Attempts,
    @Inject("identify") private readonly identify: Identify,
  ) {}

  private principal(auth: string | undefined) {
    const token = auth?.match(/^Bearer (\S+)$/)?.[1];
    const actor = token && this.identify(token);
    if (!actor) throw new UnauthorizedException();
    return actor;
  }

  private learner(auth: string | undefined) {
    const actor = this.principal(auth);
    if (actor.role !== "learner") throw new ForbiddenException();
    return id(actor.id);
  }

  @Post("lessons/:lesson/takes")
  @HttpCode(200)
  start(
    @Headers("authorization") auth: string | undefined,
    @Param("lesson") lesson: string,
    @Body() body: unknown,
  ) {
    const learner = this.learner(auth);
    const { take, previous, digest } = fields(body, ["take", "previous", "digest"]);
    return this.attempts.start(learner, id(lesson), {
      take: id(take),
      previous: integer(previous, Number.MAX_SAFE_INTEGER - 1),
      digest: id(digest, hex),
    });
  }

  @Put("jobs/:job/feedback")
  complete(
    @Headers("authorization") auth: string | undefined,
    @Param("job") job: string,
    @Body() body: unknown,
  ) {
    if (this.principal(auth).role !== "worker") throw new ForbiddenException();
    const { event, score } = fields(body, ["event", "score"]);
    return this.attempts.complete(id(job, hex), { event: id(event), score: integer(score, 100) });
  }

  @Get("lessons/:lesson/current")
  @Header("Cache-Control", "private, no-store")
  current(@Headers("authorization") auth: string | undefined, @Param("lesson") lesson: string) {
    return this.attempts.current(this.learner(auth), id(lesson));
  }
}

export async function serve(attempts: Attempts, identify: Identify) {
  @Module({
    controllers: [LessonApi],
    providers: [
      { provide: Attempts, useValue: attempts },
      { provide: "identify", useValue: identify },
    ],
  })
  class App {}
  const app = await NestFactory.create(App, { logger: false, abortOnError: false });
  await app.listen(0, "127.0.0.1");
  return app;
}
