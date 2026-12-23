import {
  openSync,
  closeSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  mkdirSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { localRoot } from "./config";
const lockFile = () => join(localRoot, "host", "demo.lock");
/** One owner per journal. Crash locks require deliberate local recovery. */
export function acquireHostLock() {
  mkdirSync(join(localRoot, "host"), { recursive: true, mode: 0o700 });
  const file = lockFile();
  let fd: number;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch {
    throw new Error(
      "Another host owns this journal, or a crash left its lock. Stop the host first. After a crash, run npm run host:unlock.",
    );
  }
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      if (readFileSync(file, "utf8") === String(process.pid)) unlinkSync(file);
    } catch {}
  };
}
export function unlockStoppedHost() {
  const file = lockFile();
  if (!existsSync(file)) return;
  const pid = Number(readFileSync(file, "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw new Error("Invalid host lock. Inspect it locally before recovery.");
  try {
    process.kill(pid, 0);
    throw new Error(
      "Host process is still running. Stop it normally before unlocking.",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  unlinkSync(file);
}
