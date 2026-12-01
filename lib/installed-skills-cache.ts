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

function cacheFilePath(): string {
  return path.join(getConfigDir(), "cache", "installed-skills.json");
}

export async function readInstalledSkillsCache(): Promise<InstalledSkillsCache | null> {
  const file = cacheFilePath();
  try {
    const raw = await fs.readFile(file, "utf-8");
    const parsed = JSON.parse(raw) as Partial<InstalledSkillsCache>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !parsed.runners ||
      typeof parsed.runners !== "object"
    ) {
      return null;
    }
    return {
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
      runners: parsed.runners,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function upsertInstalledSkillsCacheRunner(
  entry: CachedRunnerSkills,
): Promise<InstalledSkillsCache> {
  const file = cacheFilePath();
  return withFileLock(file, async () => {
    const existing = await readInstalledSkillsCache();
    const next: InstalledSkillsCache = {
      updatedAt: Math.max(existing?.updatedAt ?? 0, entry.updatedAt),
      runners: {
        ...(existing?.runners ?? {}),
        [entry.runnerId]: entry,
      },
    };
    await writeJsonAtomic(file, next);
    return next;
  });
}

export async function removeSkillsFromInstalledSkillsCache(
  runnerIds: string[],
  skillNames: string[],
  updatedAt: number,
): Promise<InstalledSkillsCache | null> {
  if (runnerIds.length === 0 || skillNames.length === 0) {
    return readInstalledSkillsCache();
  }
  const removed = new Set(
    skillNames.map((name) => name.trim().toLowerCase()).filter(Boolean),
  );
  const file = cacheFilePath();
  return withFileLock(file, async () => {
    const existing = await readInstalledSkillsCache();
    if (!existing) return null;
    const nextRunners = { ...existing.runners };
    let changed = false;
    for (const runnerId of runnerIds) {
      const entry = nextRunners[runnerId];
      if (!entry) continue;
      const filteredSkills = entry.skills.filter(
        (skill) => !removed.has(skill.name.trim().toLowerCase()),
      );
      if (filteredSkills.length !== entry.skills.length) {
        nextRunners[runnerId] = {
          ...entry,
          skills: filteredSkills,
          updatedAt,
        };
        changed = true;
      }
    }
    if (!changed) return existing;
    const next: InstalledSkillsCache = {
      updatedAt: Math.max(existing.updatedAt, updatedAt),
      runners: nextRunners,
    };
    await writeJsonAtomic(file, next);
    return next;
  });
}
