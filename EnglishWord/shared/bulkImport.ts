import { normalizeText } from './inflections';
import type { WordMeaning } from './types';

export interface ParsedBulkWordItem {
  rawLine: string;
  text: string;
  normalizedText: string;
  meanings?: WordMeaning[];
  status: 'valid' | 'duplicate' | 'invalid';
  reason?: string;
}

export interface BulkWordParseResult {
  items: ParsedBulkWordItem[];
  validItems: ParsedBulkWordItem[];
  duplicateItems: ParsedBulkWordItem[];
  invalidItems: ParsedBulkWordItem[];
}

const POS_PATTERN =
  '(?:n|v|vt|vi|adj|adv|prep|conj|pron|int|interj|art|num|det|aux|phr|a|ad)\\.';

const POS_SPLIT_REGEX = new RegExp(`(?:^|\\s+)(${POS_PATTERN})\\s*`, 'gi');
const INLINE_POS_BOUNDARY_REGEX = new RegExp(`^([a-zA-Z][^\\u4e00-\\u9fa5]*?)\\s+(${POS_PATTERN}\\s*.*)$`, 'i');

function hasChinese(str: string): boolean {
  return /[\u4e00-\u9fa5]/.test(str);
}

/**
 * 解析形如 "n. 洪水 v. 淹没"、"adj. 干旱的" 或 "有可能做某事" 的词性与中文释义片段
 */
export function parseInlineMeanings(rawDef: string, isPhrase: boolean): WordMeaning[] {
  const cleaned = rawDef.trim();
  if (!cleaned || !hasChinese(cleaned)) return [];

  const matches: Array<{ pos: string; start: number; contentStart: number }> = [];
  POS_SPLIT_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = POS_SPLIT_REGEX.exec(cleaned)) !== null) {
    matches.push({
      pos: m[1].toLowerCase(),
      start: m.index,
      contentStart: m.index + m[0].length,
    });
  }

  const meanings: WordMeaning[] = [];
  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const nextStart = i + 1 < matches.length ? matches[i + 1].start : cleaned.length;
      const zh = cleaned.slice(cur.contentStart, nextStart).replace(/[;；,\s]+$/, '').trim();
      if (zh && hasChinese(zh)) {
        meanings.push({ pos: cur.pos, zh });
      }
    }
    return meanings;
  }

  return [
    {
      pos: isPhrase ? 'phr.' : 'n./v.',
      zh: cleaned.replace(/[;；,\s]+$/, '').trim(),
    },
  ];
}

function stripLeadingIndex(line: string): string {
  return line
    .trim()
    .replace(/^(?:\(?\d{1,3}\)?[.)、．\s]+|[•·\-*▪▫●○]+\s+)/, '')
    .trim();
}

function validateEnglishEntry(text: string): string | null {
  if (!text) return '内容为空';
  if (!/[a-zA-Z]/.test(text)) return '不含有效英文单词或词组';
  if (/[\u4e00-\u9fa5]/.test(text)) return '英文词条中包含中文字符';
  if (text.length > 80) return '词条过长（超过 80 字符）';
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount > 10) return '单词数过多，请确认是否为词条而非整句';
  if (!/^[a-zA-Z0-9\s'.\-/()]+$/.test(text)) {
    return '包含非法符号，仅支持英文字母、空格及常见词组符号';
  }
  return null;
}

/**
 * 解析并校验批量粘贴的多词文本，支持以下格式混排：
 * 1. 每行一个纯英文单词或词组（如 "forecast"、"heat wave"、"be likely to do sth."）
 * 2. 每行带词性与中文释义（如 "flood n. 洪水 v. 淹没"、"be likely to do sth. 有可能做某事"）
 * 3. 单行逗号/分号分隔的多个英文单词（如 "forecast, prepare, flood"）
 */
export function parseBulkWordInput(rawInput: string): BulkWordParseResult {
  const rawLines = rawInput.split(/\r?\n/);
  const candidateLines: string[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // 若整行不含中文且不含词性标记，且包含逗号/分号，则按逗号/分号拆分为多个词条
    const hasInlinePos = new RegExp(`\\s+${POS_PATTERN}`, 'i').test(trimmed);
    if (!hasChinese(trimmed) && !hasInlinePos && /[,，;；]/.test(trimmed)) {
      const splitParts = trimmed
        .split(/[,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      candidateLines.push(...splitParts);
    } else {
      candidateLines.push(trimmed);
    }
  }

  const seenNormalized = new Set<string>();
  const items: ParsedBulkWordItem[] = [];

  for (const rawLine of candidateLines) {
    const cleanedLine = stripLeadingIndex(rawLine);
    if (!cleanedLine) continue;

    let englishPart = cleanedLine;
    let meanings: WordMeaning[] | undefined;

    // 1. 优先识别 "英文 + 词性(n./v./adj./...) + 中文"
    const posMatch = cleanedLine.match(INLINE_POS_BOUNDARY_REGEX);
    if (posMatch && hasChinese(posMatch[2])) {
      englishPart = posMatch[1].replace(/[:：\-\t—–]+$/, '').trim();
      const parsedMeanings = parseInlineMeanings(posMatch[2], englishPart.includes(' '));
      if (parsedMeanings.length > 0) {
        meanings = parsedMeanings;
      }
    } else if (hasChinese(cleanedLine)) {
      // 2. 识别 "英文词组 + 中文释义"（如 "heat wave 热浪" 或 "be likely to do sth. 有可能做某事"）
      const firstChineseIdx = cleanedLine.search(/[\u4e00-\u9fa5]/);
      if (firstChineseIdx > 0) {
        const beforeChinese = cleanedLine.slice(0, firstChineseIdx).replace(/[:：\-\t—–]+$/, '').trim();
        const afterChinese = cleanedLine.slice(firstChineseIdx).trim();
        englishPart = beforeChinese;
        const parsedMeanings = parseInlineMeanings(afterChinese, englishPart.includes(' '));
        if (parsedMeanings.length > 0) {
          meanings = parsedMeanings;
        }
      }
    }

    englishPart = englishPart.replace(/\s+/g, ' ').trim();
    const validationErr = validateEnglishEntry(englishPart);

    if (validationErr) {
      items.push({
        rawLine,
        text: englishPart || cleanedLine,
        normalizedText: '',
        status: 'invalid',
        reason: validationErr,
      });
      continue;
    }

    const normalizedText = normalizeText(englishPart);
    if (seenNormalized.has(normalizedText)) {
      items.push({
        rawLine,
        text: englishPart,
        normalizedText,
        meanings,
        status: 'duplicate',
        reason: '粘贴内容中重复，已自动去重',
      });
      continue;
    }

    seenNormalized.add(normalizedText);
    items.push({
      rawLine,
      text: englishPart,
      normalizedText,
      meanings,
      status: 'valid',
    });
  }

  return {
    items,
    validItems: items.filter((i) => i.status === 'valid'),
    duplicateItems: items.filter((i) => i.status === 'duplicate'),
    invalidItems: items.filter((i) => i.status === 'invalid'),
  };
}
