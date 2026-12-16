import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const local = resolve(".local");
const jar = join(local, "cloud-firestore-emulator-v1.22.0.jar");
const host = "127.0.0.1";
const projectId = "demo-attempt-feedback";

async function verify() {
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(jar)) sha.update(chunk);
  if (sha.digest("hex") !== "9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c") {
    throw Error("Expected Firestore emulator 1.22.0. Check the download.");
  }

  const socket = createServer().listen(0, host);
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw Error("Loopback unavailable");
  socket.close();
  await once(socket, "close");
  const port = String(address.port);
  const env = {
    HOME: local,
    USERPROFILE: local,
    TMP: local,
    TEMP: local,
    TMPDIR: local,
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    FIRESTORE_EMULATOR_HOST: `${host}:${port}`,
    GCLOUD_PROJECT: projectId,
    GCE_METADATA_HOST: "127.0.0.1:1",
  };

  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java")
    : "java";
  const db = spawn(
    java,
    [
      `-Duser.home=${local}`,
      `-Djava.io.tmpdir=${local}`,
      "-jar",
      jar,
      "--host",
      host,
      "--port",
      port,
      "--project_id",
      projectId,
      "--rules",
      resolve("firestore.rules"),
      "--single_project_mode",
      "true",
      "--single_project_mode_error",
      "true",
    ],
    { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );

  let diagnostics = "";
  for (const stream of [db.stdout, db.stderr])
    stream.on("data", (chunk) => {
      diagnostics = (diagnostics + chunk.toString()).slice(-4096);
    });
  const stop = () => {
    if (db.exitCode === null && db.signalCode === null) db.kill();
  };
  process.once("exit", stop);
  try {
    await once(db, "spawn");
    const deadline = Date.now() + 30_000;
    while (!diagnostics.includes("Dev App Server is now running")) {
      if (Date.now() > deadline || db.exitCode !== null)
        throw Error(`Emulator startup failed\n${diagnostics}`);
      await pause(100);
    }
    const run = spawn(
      process.execPath,
      ["--test", "--test-reporter=spec", "dist/test/attempts.test.js"],
      {
        env,
        windowsHide: true,
        stdio: "inherit",
        timeout: 180_000,
      },
    );
    const [status] = await once(run, "exit");
    if (status !== 0) process.exitCode = 1;
  } finally {
    if (db.exitCode === null && db.signalCode === null) {
      const done = once(db, "exit");
      stop();
      await done;
    }
    process.off("exit", stop);
  }
}
void verify();
