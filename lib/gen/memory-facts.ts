// Absence claims ("tag output is empty", "no local branches") are frequently
// wrong once the repo changes and were previously replayed as verified facts.
// Only keep them out of memory; positive observations are always kept.
const ABSENCE_PATTERN =
  /\b(is|are|was|were)\s+(currently\s+)?(empty|missing|absent)\b|\bno\s+(local\s+)?(git\s+)?(tags?|commits?|branches?|changes?|remotes?|files?|directories)\b|\bnot\s+(configured|set|found|present|created|available)\b|\bdoes\s+not\s+exist\b|\bhas\s+no\b|ありません|空です|存在しません|設定されていません|没有|为空|不存在|未设置|未配置/;

const REPO_STATE_NOUN_PATTERN =
  /\b(tags?|commits?|branches?|changes?|files?|dirs?|directories|repos?|repositories|remotes?|versions?)\b|タグ|コミット|ブランチ|ファイル|リポジトリ|変更|标签|提交|分支|文件|仓库|版本/;

export function isAbsenceRepoFact(fact: string): boolean {
  return ABSENCE_PATTERN.test(fact) && REPO_STATE_NOUN_PATTERN.test(fact);
}

export function mergeMemoryFacts(
  existing: string[],
  additions: string[] | undefined,
  limit = 30,
): string[] {
  const cleaned = (additions ?? [])
    .map((fact) => fact.trim())
    .filter((fact) => fact.length > 0 && !isAbsenceRepoFact(fact));

  if (cleaned.length === 0) {
    return existing;
  }
  return Array.from(new Set([...existing, ...cleaned])).slice(-limit);
}
