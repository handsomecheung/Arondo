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
