import { MergedInflectionItem, WordInflections } from './types';

export function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const INFLECTION_META: Array<{ key: keyof WordInflections; label: string }> = [
  { key: 'plural', label: '复数' },
  { key: 'thirdPerson', label: '第三人称单数' },
  { key: 'presentParticiple', label: '现在分词' },
  { key: 'pastTense', label: '过去式' },
  { key: 'pastParticiple', label: '过去分词' },
  { key: 'comparative', label: '比较级' },
  { key: 'superlative', label: '最高级' },
];

export const INFLECTION_LABEL_MAP: Record<string, string> = Object.fromEntries(
  INFLECTION_META.map((m) => [m.key, m.label])
);

/**
 * 自动合并相同拼写的词形变化，过滤与原词拼写完全一致的无意义重复项
 */
export function mergeWordInflections(
  baseText: string,
  inflections?: WordInflections
): MergedInflectionItem[] {
  if (!inflections) return [];

  const normalizedBase = normalizeText(baseText);
  const map = new Map<string, { labels: string[]; originalForm: string }>();

  for (const { key, label } of INFLECTION_META) {
    const rawVal = inflections[key];
    if (!rawVal) continue;

    const trimmed = rawVal.trim();
    if (!trimmed) continue;

    const normalized = normalizeText(trimmed);
    // 与原词完全相同的变化形式（如 cut 的过去式/过去分词）不单独作为变形考核
    if (normalized === normalizedBase) continue;

    const existing = map.get(normalized);
    if (existing) {
      if (!existing.labels.includes(label)) {
        existing.labels.push(label);
      }
    } else {
      map.set(normalized, {
        labels: [label],
        originalForm: trimmed,
      });
    }
  }

  return Array.from(map.values()).map((item) => ({
    labels: item.labels,
    form: item.originalForm,
  }));
}

export interface SlotToken {
  index: number;
  char: string;
  isSlot: boolean; // 字母为 true；空格/连字符等分隔符为 false
}

/**
 * 将单词或词组拆解为下划线字母槽位和静态标点/空格
 */
export function tokenizeIntoSlots(targetText: string): SlotToken[] {
  const result: SlotToken[] = [];
  const chars = Array.from(targetText);

  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    // 字母属于可输入槽位，其余（空格、横杠、点、标点）为静态展示
    const isLetter = /[a-zA-Z]/.test(char);
    result.push({
      index: i,
      char,
      isSlot: isLetter,
    });
  }

  return result;
}

/**
 * 按空格分隔单词分组，确保短语仅在单词边界换行，绝不在单个单词内部截断串行；
 * 连字符或撇号等单词内符号保留在同一单词分组中，并维持原始 token.index。
 */
export function groupTokensByWord(tokens: SlotToken[]): SlotToken[][] {
  const groups: SlotToken[][] = [];
  let currentGroup: SlotToken[] = [];

  for (const token of tokens) {
    if (!token.isSlot && /\s/.test(token.char)) {
      if (currentGroup.length > 0) {
        groups.push(currentGroup);
        currentGroup = [];
      }
    } else {
      currentGroup.push(token);
    }
  }

  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  return groups;
}

export interface ClozeSplitResult {
  before: string;
  matchedTarget: string;
  after: string;
  found: boolean;
}

/**
 * 安全切分例句用于 2.4 语境挖空填空，并对后续句中重复出现的同形词进行遮罩防剧透
 */
export function splitSentenceForCloze(
  sentence: string,
  targetInSentence: string,
  baseWord: string,
  inflections?: WordInflections
): ClozeSplitResult {
  const rawCandidates = [
    targetInSentence,
    baseWord,
    inflections?.pastTense,
    inflections?.pastParticiple,
    inflections?.presentParticiple,
    inflections?.thirdPerson,
    inflections?.plural,
    inflections?.comparative,
    inflections?.superlative,
  ];

  const candidates: string[] = [];
  for (const cand of rawCandidates) {
    if (typeof cand === 'string') {
      const trimmed = cand.trim();
      if (trimmed && !candidates.some((c) => c.toLowerCase() === trimmed.toLowerCase())) {
        candidates.push(trimmed);
      }
    }
  }

  for (const cand of candidates) {
    const escaped = escapeRegExp(cand);
    const wordBoundaryRegex = new RegExp(`\\b(${escaped})\\b`, 'i');
    const plainRegex = new RegExp(`(${escaped})`, 'i');
    const match = wordBoundaryRegex.exec(sentence) || plainRegex.exec(sentence);

    if (match && match.index !== undefined) {
      const matchedTarget = match[1];
      const before = sentence.slice(0, match.index);
      const afterRaw = sentence.slice(match.index + matchedTarget.length);
      const maskRegex = new RegExp(`\\b${escapeRegExp(matchedTarget)}\\b`, 'gi');
      const after = afterRaw.replace(maskRegex, '____');
      return {
        before,
        matchedTarget,
        after,
        found: true,
      };
    }
  }

  return {
    before: sentence,
    matchedTarget: (targetInSentence || baseWord || '').trim(),
    after: '',
    found: false,
  };
}

export interface SentenceSegment {
  text: string;
  highlight: boolean;
}

/**
 * 安全高亮例句中的目标词或词组（转义正则特殊字符）
 */
export function highlightTargetSegments(
  sentence: string,
  targetInSentence: string
): SentenceSegment[] {
  const target = (targetInSentence || '').trim();
  if (!target) {
    return [{ text: sentence, highlight: false }];
  }

  const escaped = escapeRegExp(target);
  const boundaryRegex = new RegExp(`(\\b${escaped}\\b)`, 'gi');
  let parts = sentence.split(boundaryRegex);

  if (parts.length === 1) {
    const plainRegex = new RegExp(`(${escaped})`, 'gi');
    parts = sentence.split(plainRegex);
  }

  const lowerTarget = target.toLowerCase();
  return parts
    .filter((p) => p.length > 0)
    .map((part) => ({
      text: part,
      highlight: part.toLowerCase() === lowerTarget,
    }));
}
