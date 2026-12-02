import fs from "fs/promises";
import path from "path";
import { getConfigDir } from "./config";
import { withFileLock, writeJsonAtomic } from "./fileLock";
import type { InstalledSkill } from "./skills";

export interface CachedRunnerSkills {
  runnerId: string;
  runnerName: string;
  hostname?: string;
  skills: InstalledSkill[];
  raw?: string;
  updatedAt: number;
}

export interface InstalledSkillsCache {
  updatedAt: number;
  runners: Record<string, CachedRunnerSkills>;
}

function runnersDir(): string {
  return path.join(getConfigDir(), "cache", "skills", "runners");
}

function cacheFilePath(runnerId: string): string {
  if (
    !runnerId ||
    runnerId === "." ||
    runnerId === ".." ||
    /[\\/\0]/.test(runnerId)
  ) {
    throw new Error(`Invalid runner id: ${runnerId}`);
  }
  return path.join(runnersDir(), runnerId, "installed.json");
}

async function readRunnerEntry(
  runnerId: string,
): Promise<CachedRunnerSkills | null> {
  try {
    const raw = await fs.readFile(cacheFilePath(runnerId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<CachedRunnerSkills>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.skills)) {
      return null;
    }
    return { ...(parsed as CachedRunnerSkills), runnerId };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function buildCache(entries: CachedRunnerSkills[]): InstalledSkillsCache | null {
  if (entries.length === 0) return null;
  const runners: Record<string, CachedRunnerSkills> = {};
  let updatedAt = 0;
  for (const entry of entries) {
    runners[entry.runnerId] = entry;
    updatedAt = Math.max(updatedAt, entry.updatedAt || 0);
  }
  return { updatedAt, runners };
}

export async function readInstalledSkillsCache(): Promise<InstalledSkillsCache | null> {
  let dirs: string[];
  try {
    const items = await fs.readdir(runnersDir(), { withFileTypes: true });
    dirs = items.filter((item) => item.isDirectory()).map((item) => item.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const entries = (
    await Promise.all(dirs.map((runnerId) => readRunnerEntry(runnerId)))
  ).filter((entry): entry is CachedRunnerSkills => entry !== null);
  return buildCache(entries);
}

export async function upsertInstalledSkillsCacheRunner(
  entry: CachedRunnerSkills,
): Promise<InstalledSkillsCache> {
  const file = cacheFilePath(entry.runnerId);
  await withFileLock(file, () => writeJsonAtomic(file, entry));
  return (await readInstalledSkillsCache()) ?? { updatedAt: entry.updatedAt, runners: {} };
}

export async function removeSkillsFromInstalledSkillsCache(
  runnerIds: string[],
  skillNames: string[],
  updatedAt: number,
): Promise<InstalledSkillsCache | null> {
  if (runnerIds.length > 0 && skillNames.length > 0) {
    const removed = new Set(
      skillNames.map((name) => name.trim().toLowerCase()).filter(Boolean),
    );
    await Promise.all(
      runnerIds.map(async (runnerId) => {
        const file = cacheFilePath(runnerId);
        await withFileLock(file, async () => {
          const entry = await readRunnerEntry(runnerId);
          if (!entry) return;
          const filteredSkills = entry.skills.filter(
            (skill) => !removed.has(skill.name.trim().toLowerCase()),
          );
          if (filteredSkills.length === entry.skills.length) return;
          await writeJsonAtomic(file, {
            ...entry,
            skills: filteredSkills,
            updatedAt,
          });
        });
      }),
    );
  }
  return readInstalledSkillsCache();
}
