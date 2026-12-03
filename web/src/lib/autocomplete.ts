export type AutocompleteOption = {
  id: string;
  name: string;
  /** 辅助展示标签（如渠道类型）。 */
  meta?: string;
  /** 附加可检索关键词，命中时权重低于名称本身。 */
  keywords?: readonly string[];
  /** 近期活跃次数（来自最近请求样本），用于空输入推荐与同分排序。 */
  recentCount?: number;
};

export type HighlightRange = readonly [start: number, end: number];

export type AutocompleteEntry = {
  item: AutocompleteOption;
  ranges: HighlightRange[];
};

export type AutocompleteGroup = {
  id: string;
  label?: string;
  items: AutocompleteEntry[];
};

export type AutocompleteResult = {
  groups: AutocompleteGroup[];
  totalMatched: number;
  hiddenCount: number;
};

const MAX_RECENT_IDS = 6;
const DEFAULT_INITIAL_LIMIT = 10;
const DEFAULT_SEARCH_LIMIT = 20;

const nameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const separatorPattern = /[\s_\-./:()[\]]/;

function compareByName(a: AutocompleteOption, b: AutocompleteOption) {
  return nameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id);
}

/** 读取最近选择过的筛选项 ID；本地存储不可用时返回空列表。 */
export function readRecentIds(storageKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .slice(0, MAX_RECENT_IDS);
  } catch {
    return [];
  }
}

/** 记录最近选择的筛选项 ID，置顶去重后写回本地存储。 */
export function recordRecentId(storageKey: string, id: string): string[] {
  if (!id) return readRecentIds(storageKey);
  const next = [id, ...readRecentIds(storageKey).filter((item) => item !== id)].slice(0, MAX_RECENT_IDS);
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // 忽略隐私模式或配额限制导致的写入失败
  }
  return next;
}

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1] ?? '';
  const curr = text[index] ?? '';
  if (separatorPattern.test(prev)) return true;
  const prevIsLower = prev >= 'a' && prev <= 'z';
  const currIsUpper = curr >= 'A' && curr <= 'Z';
  if (prevIsLower && currIsUpper) return true;
  const prevIsDigit = prev >= '0' && prev <= '9';
  const currIsDigit = curr >= '0' && curr <= '9';
  return prevIsDigit !== currIsDigit;
}

function mergeRanges(ranges: readonly HighlightRange[]): HighlightRange[] {
  if (ranges.length <= 1) return [...ranges];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: HighlightRange[] = [];
  for (const [start, end] of sorted) {
    if (start >= end) continue;
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], end)];
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/** 按匹配区间拆分文本，便于高亮渲染。 */
export function splitHighlightSegments(
  text: string,
  ranges: readonly HighlightRange[],
): { start: number; text: string; matched: boolean }[] {
  if (!ranges.length) return [{ start: 0, text, matched: false }];
  const segments: { start: number; text: string; matched: boolean }[] = [];
  let cursor = 0;
  for (const [start, end] of mergeRanges(ranges)) {
    const safeStart = Math.max(cursor, Math.min(start, text.length));
    const safeEnd = Math.max(safeStart, Math.min(end, text.length));
    if (safeStart > cursor) segments.push({ start: cursor, text: text.slice(cursor, safeStart), matched: false });
    if (safeEnd > safeStart) segments.push({ start: safeStart, text: text.slice(safeStart, safeEnd), matched: true });
    cursor = safeEnd;
  }
  if (cursor < text.length) segments.push({ start: cursor, text: text.slice(cursor), matched: false });
  return segments;
}

function isSubsequence(haystack: string, needle: string): boolean {
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}

/**
 * 模糊子序列最优对齐：偏好词首、分隔边界与连续命中，避免零散误匹配。
 */
function matchSubsequence(
  name: string,
  lower: string,
  token: string,
): { score: number; ranges: HighlightRange[] } | null {
  const m = token.length;
  const n = lower.length;
  if (m < 2 || m > n || !isSubsequence(lower, token)) return null;

  const NEG_INF = -1e9;
  const dp: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(NEG_INF));
  const prev: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(-1));

  const charBonus = (j: number) => (j === 0 ? 35 : isWordBoundary(name, j) ? 30 : 10);

  for (let j = 0; j < n; j++) {
    if (lower[j] === token[0]) {
      dp[0][j] = charBonus(j) - Math.min(j, 10);
    }
  }

  for (let i = 1; i < m; i++) {
    const target = token[i];
    for (let j = i; j < n; j++) {
      if (lower[j] !== target) continue;
      let bestPrevScore = NEG_INF;
      let bestPrevIdx = -1;
      for (let p = i - 1; p < j; p++) {
        const prevScore = dp[i - 1][p];
        if (prevScore <= NEG_INF / 2) continue;
        const transition = j === p + 1 ? 18 : -Math.min(j - p - 1, 8);
        const candidate = prevScore + transition;
        if (candidate > bestPrevScore) {
          bestPrevScore = candidate;
          bestPrevIdx = p;
        }
      }
      if (bestPrevIdx >= 0) {
        dp[i][j] = bestPrevScore + charBonus(j);
        prev[i][j] = bestPrevIdx;
      }
    }
  }

  let bestEnd = -1;
  let bestScore = NEG_INF;
  for (let j = m - 1; j < n; j++) {
    if (dp[m - 1][j] > bestScore) {
      bestScore = dp[m - 1][j];
      bestEnd = j;
    }
  }
  if (bestEnd < 0) return null;

  const indices = new Array<number>(m);
  let cursor = bestEnd;
  for (let i = m - 1; i >= 0; i--) {
    indices[i] = cursor;
    cursor = prev[i][cursor];
  }

  const span = indices[m - 1] - indices[0] + 1;
  let hasAnchorOrRun = false;
  for (let i = 0; i < m; i++) {
    const pos = indices[i];
    if (pos === 0 || isWordBoundary(name, pos) || (i > 0 && pos === indices[i - 1] + 1)) {
      hasAnchorOrRun = true;
      break;
    }
  }
  if (!hasAnchorOrRun && span > m * 4) return null;

  const ranges: HighlightRange[] = indices.map((pos) => [pos, pos + 1]);
  return {
    score: 1000 + Math.max(0, bestScore),
    ranges: mergeRanges(ranges),
  };
}

function matchNameToken(name: string, token: string): { score: number; ranges: HighlightRange[] } | null {
  const lower = name.toLowerCase();
  const n = lower.length;
  const m = token.length;
  if (!m) return null;

  if (lower === token) {
    return { score: 5000, ranges: [[0, n]] };
  }
  if (lower.startsWith(token)) {
    return { score: 4000 + Math.round((m / n) * 200), ranges: [[0, m]] };
  }

  let searchFrom = 1;
  while (searchFrom <= n - m) {
    const idx = lower.indexOf(token, searchFrom);
    if (idx < 0) break;
    if (isWordBoundary(name, idx)) {
      return {
        score: 3000 - Math.min(idx * 2, 200) + Math.round((m / n) * 150),
        ranges: [[idx, idx + m]],
      };
    }
    searchFrom = idx + 1;
  }

  const subIdx = lower.indexOf(token);
  if (subIdx >= 0) {
    return {
      score: 2000 - Math.min(subIdx * 2, 200) + Math.round((m / n) * 150),
      ranges: [[subIdx, subIdx + m]],
    };
  }

  return matchSubsequence(name, lower, token);
}

function matchKeywordToken(keywords: readonly string[] | undefined, token: string): number {
  if (!keywords?.length) return 0;
  let best = 0;
  for (const raw of keywords) {
    const keyword = raw.toLowerCase();
    if (keyword === token) best = Math.max(best, 1750);
    else if (keyword.startsWith(token)) best = Math.max(best, 1700);
    else if (keyword.includes(token)) best = Math.max(best, 1600);
  }
  return best;
}

/**
 * 启发式生成自动补全候选：
 * - 空输入时优先展示最近选择与近期活跃项，避免一次性铺开全部选项；
 * - 有输入时按精确 > 前缀 > 词边界 > 子串 > 关键词 > 模糊子序列排序，并以近期活跃与最近选择微调同档次顺序。
 */
export function buildAutocompleteSuggestions(
  options: readonly AutocompleteOption[],
  {
    query,
    selectedId,
    recentIds,
    initialLimit = DEFAULT_INITIAL_LIMIT,
    searchLimit = DEFAULT_SEARCH_LIMIT,
  }: {
    query: string;
    selectedId?: string;
    recentIds: readonly string[];
    initialLimit?: number;
    searchLimit?: number;
  },
): AutocompleteResult {
  const trimmed = query.trim().toLowerCase();

  if (!trimmed) {
    const byId = new Map(options.map((option) => [option.id, option]));
    const used = new Set<string>();
    const groups: AutocompleteGroup[] = [];

    const recentCandidates: AutocompleteEntry[] = [];
    const prioritizedIds = selectedId ? [selectedId, ...recentIds] : [...recentIds];
    for (const id of prioritizedIds) {
      if (used.has(id) || recentCandidates.length >= 4) continue;
      const item = byId.get(id);
      if (!item) continue;
      used.add(id);
      recentCandidates.push({ item, ranges: [] });
    }
    if (recentCandidates.length) {
      groups.push({ id: 'recent', label: '最近选择', items: recentCandidates });
    }

    const activeCap = recentCandidates.length ? 6 : 8;
    const activeCandidates = options
      .filter((option) => !used.has(option.id) && (option.recentCount ?? 0) > 0)
      .sort((a, b) => (b.recentCount ?? 0) - (a.recentCount ?? 0) || compareByName(a, b))
      .slice(0, activeCap);
    if (activeCandidates.length) {
      for (const item of activeCandidates) used.add(item.id);
      groups.push({
        id: 'active',
        label: '近期活跃',
        items: activeCandidates.map((item) => ({ item, ranges: [] })),
      });
    }

    const shownSoFar = used.size;
    if (shownSoFar < initialLimit) {
      const rest = options
        .filter((option) => !used.has(option.id))
        .sort(compareByName)
        .slice(0, initialLimit - shownSoFar);
      if (rest.length) {
        for (const item of rest) used.add(item.id);
        groups.push({
          id: 'more',
          label: groups.length ? '其他' : undefined,
          items: rest.map((item) => ({ item, ranges: [] })),
        });
      }
    }

    return {
      groups,
      totalMatched: options.length,
      hiddenCount: Math.max(0, options.length - used.size),
    };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const recentRank = new Map(recentIds.map((id, index) => [id, index]));

  const scored: { entry: AutocompleteEntry; score: number }[] = [];
  for (const option of options) {
    let totalScore = 0;
    const allRanges: HighlightRange[] = [];
    let matchedAll = true;

    for (const token of tokens) {
      const nameMatch = matchNameToken(option.name, token);
      const keywordScore = matchKeywordToken(option.keywords, token);
      if (!nameMatch && !keywordScore) {
        matchedAll = false;
        break;
      }
      if (nameMatch && nameMatch.score >= keywordScore) {
        totalScore += nameMatch.score;
        allRanges.push(...nameMatch.ranges);
      } else {
        totalScore += keywordScore;
        if (nameMatch) allRanges.push(...nameMatch.ranges);
      }
    }

    if (!matchedAll) continue;

    // 启发式加权：有上限，只影响同档次排序，不会让弱模糊匹配压过精确/前缀匹配。
    const rank = recentRank.get(option.id);
    if (rank !== undefined) totalScore += (MAX_RECENT_IDS - rank) * 20;
    if (option.recentCount && option.recentCount > 0) {
      totalScore += Math.min(80, Math.round(Math.log2(option.recentCount + 1) * 16));
    }

    scored.push({
      entry: { item: option, ranges: mergeRanges(allRanges) },
      score: totalScore,
    });
  }

  scored.sort((a, b) => b.score - a.score || compareByName(a.entry.item, b.entry.item));

  const visible = scored.slice(0, searchLimit).map((item) => item.entry);
  return {
    groups: visible.length ? [{ id: 'matches', items: visible }] : [],
    totalMatched: scored.length,
    hiddenCount: Math.max(0, scored.length - visible.length),
  };
}
