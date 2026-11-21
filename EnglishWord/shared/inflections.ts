import { MergedInflectionItem, WordInflections, WordMeaning } from './types';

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

const VERB_POS_TOKENS = new Set(['v', 'vt', 'vi', 'verb', 'aux', 'aux.v', 'v.aux', 'modal']);
const NOUN_POS_TOKENS = new Set(['n', 'noun', 'cn', 'un']);
const ADJ_POS_TOKENS = new Set(['adj', 'a', 'adjective']);
const ADV_POS_TOKENS = new Set(['adv', 'ad', 'adverb']);
const PHRASE_POS_TOKENS = new Set(['phr', 'phrase', 'idiom']);
const OTHER_POS_TOKENS = new Set([
  'prep', 'conj', 'pron', 'int', 'interj', 'art', 'num', 'det', 'abbr', 'pref', 'suf',
]);

export const NON_VERB_PHRASE_PREFIXES = new Set([
  'a', 'an', 'the', 'in', 'on', 'at', 'of', 'by', 'for', 'to', 'with', 'from', 'as', 'into',
  'out', 'off', 'up', 'down', 'over', 'under', 'about', 'after', 'before', 'between', 'through',
  'without', 'within', 'more', 'most', 'very', 'too', 'so', 'such', 'no', 'not', 'all', 'every',
  'each', 'some', 'any', 'good', 'bad', 'high', 'low', 'new', 'old', 'big', 'small', 'long',
  'short', 'first', 'last', 'next', 'other', 'same', 'one', 'two', 'this', 'that', 'these',
  'those', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
]);

export const COMMON_VERB_PHRASE_LEADS = new Set([
  'be', 'have', 'do', 'go', 'run', 'give', 'take', 'write', 'see', 'eat', 'make', 'come', 'get',
  'know', 'think', 'buy', 'bring', 'catch', 'teach', 'speak', 'break', 'choose', 'keep', 'leave',
  'feel', 'find', 'lose', 'pay', 'say', 'sell', 'send', 'spend', 'stand', 'tell', 'understand',
  'win', 'put', 'cut', 'read', 'hear', 'meet', 'sit', 'sleep', 'wear', 'fly', 'draw', 'grow',
  'throw', 'begin', 'drink', 'sing', 'swim', 'look', 'turn', 'set', 'call', 'carry', 'check',
  'clean', 'clear', 'close', 'count', 'deal', 'depend', 'die', 'dress', 'drop', 'end', 'fall',
  'figure', 'fill', 'focus', 'follow', 'hand', 'hang', 'head', 'help', 'hold', 'hurry', 'join',
  'jump', 'knock', 'laugh', 'lay', 'lead', 'let', 'lie', 'listen', 'live', 'lock', 'log', 'mix',
  'move', 'open', 'pass', 'pick', 'play', 'point', 'pull', 'push', 'reach', 'refer', 'relate',
  'rely', 'reply', 'respond', 'result', 'ring', 'rise', 'save', 'search', 'share', 'show',
  'shut', 'sign', 'slow', 'sort', 'start', 'stay', 'step', 'stick', 'stop', 'suffer', 'switch',
  'talk', 'tear', 'try', 'use', 'wait', 'wake', 'walk', 'wash', 'watch', 'wipe', 'work', 'worry',
  'agree', 'adapt', 'adjust', 'apply', 'belong', 'care', 'consist', 'contribute', 'devote',
  'insist', 'lead', 'object', 'prefer', 'prepare', 'prevent', 'protect', 'provide', 'remind',
]);

export interface PosFlags {
  hasVerb: boolean;
  hasNoun: boolean;
  hasUncountableOnly: boolean;
  hasAdj: boolean;
  hasAdv: boolean;
  hasPhrase: boolean;
  hasKnownPos: boolean;
}

/**
 * 从词条释义列表中提取精确词性标记（避免将 adv. 误判为 v.，忽略占位符释义的兜底词性）
 */
export function extractPosFlags(meanings?: WordMeaning[]): PosFlags {
  const flags: PosFlags = {
    hasVerb: false,
    hasNoun: false,
    hasUncountableOnly: false,
    hasAdj: false,
    hasAdv: false,
    hasPhrase: false,
    hasKnownPos: false,
  };

  if (!Array.isArray(meanings) || meanings.length === 0) {
    return flags;
  }

  let hasCountableOrGenericNoun = false;
  let hasUncountableNoun = false;
  let hasOther = false;

  for (const m of meanings) {
    if (!m || typeof m.pos !== 'string') continue;
    const zh = typeof m.zh === 'string' ? m.zh : '';
    if (zh.includes('暂无中文') || zh.includes('请手动输入') || zh.includes('请编辑')) {
      continue;
    }

    const tokens = m.pos
      .toLowerCase()
      .split(/[/,&\s;；]+/)
      .map((t) => t.replace(/\.+$/, '').trim())
      .filter(Boolean);

    for (const token of tokens) {
      if (VERB_POS_TOKENS.has(token)) {
        flags.hasVerb = true;
      } else if (NOUN_POS_TOKENS.has(token)) {
        flags.hasNoun = true;
        if (token === 'un') {
          hasUncountableNoun = true;
        } else {
          hasCountableOrGenericNoun = true;
        }
      } else if (ADJ_POS_TOKENS.has(token)) {
        flags.hasAdj = true;
      } else if (ADV_POS_TOKENS.has(token)) {
        flags.hasAdv = true;
      } else if (PHRASE_POS_TOKENS.has(token)) {
        flags.hasPhrase = true;
      } else if (OTHER_POS_TOKENS.has(token)) {
        hasOther = true;
      }
    }
  }

  flags.hasUncountableOnly = hasUncountableNoun && !hasCountableOrGenericNoun;
  flags.hasKnownPos =
    flags.hasVerb || flags.hasNoun || flags.hasAdj || flags.hasAdv || flags.hasPhrase || hasOther;

  return flags;
}

/**
 * 判断多词短语是否属于动词短语（仅动词短语才应包含第三人称单数/分词/过去式变形）
 */
export function isVerbPhrase(phrase: string, meanings?: WordMeaning[]): boolean {
  const norm = normalizeText(phrase);
  if (!norm.includes(' ')) return false;
  const firstWord = norm.split(/\s+/)[0];
  if (!firstWord || NON_VERB_PHRASE_PREFIXES.has(firstWord)) {
    return false;
  }
  const posFlags = extractPosFlags(meanings);
  if (posFlags.hasVerb) return true;
  return COMMON_VERB_PHRASE_LEADS.has(firstWord);
}

function cleanInflectionValue(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'none' || lower === 'n/a' || lower === 'null' || lower === '-' || lower === '无') {
    return undefined;
  }
  if (!/[a-zA-Z]/.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * 严格按单词词性与短语类型过滤词形变化：
 * - 动词 (v./vt./vi.)：第三人称单数、现在分词、过去式、过去分词
 * - 名词 (n.)：复数
 * - 形容词/副词 (adj./adv.)：比较级、最高级
 * - 介词/连词/代词/非动词短语：不包含无意义的词形变化
 */
export function filterInflectionsByPos(
  baseText: string,
  inflections?: WordInflections,
  meanings?: WordMeaning[]
): WordInflections {
  if (!inflections) return {};

  const normBase = normalizeText(baseText);
  const isPhrase = normBase.includes(' ');
  const posFlags = extractPosFlags(meanings);

  const allowedKeys = new Set<keyof WordInflections>();

  if (isPhrase) {
    if (isVerbPhrase(normBase, meanings)) {
      allowedKeys.add('thirdPerson');
      allowedKeys.add('presentParticiple');
      allowedKeys.add('pastTense');
      allowedKeys.add('pastParticiple');
    }
  } else if (posFlags.hasKnownPos) {
    if (posFlags.hasNoun && !posFlags.hasUncountableOnly) {
      allowedKeys.add('plural');
    }
    if (posFlags.hasVerb) {
      allowedKeys.add('thirdPerson');
      allowedKeys.add('presentParticiple');
      allowedKeys.add('pastTense');
      allowedKeys.add('pastParticiple');
    }
    if (posFlags.hasAdj || posFlags.hasAdv) {
      allowedKeys.add('comparative');
      allowedKeys.add('superlative');
    }
  } else {
    // 若未提供有效词性，保留传入的合法非空词形以兼容旧数据或直接调用
    for (const { key } of INFLECTION_META) {
      allowedKeys.add(key);
    }
  }

  const filtered: WordInflections = {};
  for (const { key } of INFLECTION_META) {
    if (!allowedKeys.has(key)) continue;
    const cleaned = cleanInflectionValue(inflections[key]);
    if (cleaned) {
      filtered[key] = cleaned;
    }
  }
  return filtered;
}

/**
 * 自动合并相同拼写的词形变化，过滤与原词拼写完全一致或不符合词性的无意义重复项
 */
export function mergeWordInflections(
  baseText: string,
  inflections?: WordInflections,
  meanings?: WordMeaning[]
): MergedInflectionItem[] {
  if (!inflections) return [];

  const validInflections = meanings ? filterInflectionsByPos(baseText, inflections, meanings) : inflections;
  const normalizedBase = normalizeText(baseText);
  const map = new Map<string, { labels: string[]; originalForm: string }>();

  for (const { key, label } of INFLECTION_META) {
    const rawVal = validInflections[key];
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
