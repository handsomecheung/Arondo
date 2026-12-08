import fs from "fs/promises";
import path from "path";

// Store the lock map on `process` because `server.ts` (tsx) and Next.js API
// routes (Turbopack) have separate module/global scopes in the same process.
const p = process as typeof process & {
  __arondoFileLocks?: Map<string, Promise<unknown>>;
};
const fileLocks = (p.__arondoFileLocks ??= new Map<string, Promise<unknown>>());

// Per-file-path serialization so concurrent read-modify-write operations
// (e.g. two runners reconnecting at once, or two agent tasks finishing
// around the same time) can't race each other into a lost update or a
// corrupted file.
export async function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const resolved = path.resolve(filePath);
  const prev = fileLocks.get(resolved) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  fileLocks.set(resolved, tail);
  tail.then(() => {
    if (fileLocks.get(resolved) === tail) {
      fileLocks.delete(resolved);
    }
  });
  return run;
}

// Writes to a temp file then renames into place (atomic on POSIX), so a
// crash or a racing writer never leaves a partially-written file behind.
export async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  try {
    await fs.writeFile(tmpPath, content, typeof content === "string" ? "utf-8" : undefined);
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await writeFileAtomic(filePath, JSON.stringify(data, null, 2));
}

export async function writeLockedFile(filePath: string, content: string | Buffer): Promise<void> {
  await withFileLock(filePath, () => writeFileAtomic(filePath, content));
}

export async function updateJsonFile<T>(
  filePath: string,
  defaultValue: T,
  updater: (current: T) => T | Promise<T>,
): Promise<T> {
  return withFileLock(filePath, async () => {
    let current: T;
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      current = JSON.parse(raw) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error(`[updateJsonFile] failed to parse ${filePath}, resetting to default:`, err);
      }
      current = structuredClone(defaultValue);
    }
    const next = await updater(current);
    await writeJsonAtomic(filePath, next);
    return next;
  });
}
