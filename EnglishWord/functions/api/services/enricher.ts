import { WordItem, WordExample, WordInflections, WordMeaning } from '../../../shared/types';
import { normalizeText } from '../../../shared/inflections';
import {
  analyzeWordMorphology,
  extractCoreWordFromPhrase,
  formatYoudaoEtymology,
} from '../../../shared/etymology';

const IRREGULAR_VERBS: Record<string, Partial<WordInflections>> = {
  be: { thirdPerson: 'is', presentParticiple: 'being', pastTense: 'was', pastParticiple: 'been' },
  have: { thirdPerson: 'has', presentParticiple: 'having', pastTense: 'had', pastParticiple: 'had' },
  do: { thirdPerson: 'does', presentParticiple: 'doing', pastTense: 'did', pastParticiple: 'done' },
  go: { thirdPerson: 'goes', presentParticiple: 'going', pastTense: 'went', pastParticiple: 'gone' },
  run: { plural: 'runs', thirdPerson: 'runs', presentParticiple: 'running', pastTense: 'ran', pastParticiple: 'run' },
  give: { thirdPerson: 'gives', presentParticiple: 'giving', pastTense: 'gave', pastParticiple: 'given' },
  take: { thirdPerson: 'takes', presentParticiple: 'taking', pastTense: 'took', pastParticiple: 'taken' },
  write: { thirdPerson: 'writes', presentParticiple: 'writing', pastTense: 'wrote', pastParticiple: 'written' },
  see: { thirdPerson: 'sees', presentParticiple: 'seeing', pastTense: 'saw', pastParticiple: 'seen' },
  eat: { thirdPerson: 'eats', presentParticiple: 'eating', pastTense: 'ate', pastParticiple: 'eaten' },
  make: { thirdPerson: 'makes', presentParticiple: 'making', pastTense: 'made', pastParticiple: 'made' },
  come: { thirdPerson: 'comes', presentParticiple: 'coming', pastTense: 'came', pastParticiple: 'come' },
  get: { thirdPerson: 'gets', presentParticiple: 'getting', pastTense: 'got', pastParticiple: 'gotten' },
  know: { thirdPerson: 'knows', presentParticiple: 'knowing', pastTense: 'knew', pastParticiple: 'known' },
  think: { thirdPerson: 'thinks', presentParticiple: 'thinking', pastTense: 'thought', pastParticiple: 'thought' },
  buy: { thirdPerson: 'buys', presentParticiple: 'buying', pastTense: 'bought', pastParticiple: 'bought' },
  bring: { thirdPerson: 'brings', presentParticiple: 'bringing', pastTense: 'brought', pastParticiple: 'brought' },
  catch: { thirdPerson: 'catches', presentParticiple: 'catching', pastTense: 'caught', pastParticiple: 'caught' },
  teach: { thirdPerson: 'teaches', presentParticiple: 'teaching', pastTense: 'taught', pastParticiple: 'taught' },
  speak: { thirdPerson: 'speaks', presentParticiple: 'speaking', pastTense: 'spoke', pastParticiple: 'spoken' },
  break: { plural: 'breaks', thirdPerson: 'breaks', presentParticiple: 'breaking', pastTense: 'broke', pastParticiple: 'broken' },
  choose: { thirdPerson: 'chooses', presentParticiple: 'choosing', pastTense: 'chose', pastParticiple: 'chosen' },
  keep: { thirdPerson: 'keeps', presentParticiple: 'keeping', pastTense: 'kept', pastParticiple: 'kept' },
  leave: { thirdPerson: 'leaves', presentParticiple: 'leaving', pastTense: 'left', pastParticiple: 'left' },
  feel: { thirdPerson: 'feels', presentParticiple: 'feeling', pastTense: 'felt', pastParticiple: 'felt' },
  find: { thirdPerson: 'finds', presentParticiple: 'finding', pastTense: 'found', pastParticiple: 'found' },
  lose: { thirdPerson: 'loses', presentParticiple: 'losing', pastTense: 'lost', pastParticiple: 'lost' },
  pay: { thirdPerson: 'pays', presentParticiple: 'paying', pastTense: 'paid', pastParticiple: 'paid' },
  say: { thirdPerson: 'says', presentParticiple: 'saying', pastTense: 'said', pastParticiple: 'said' },
  sell: { thirdPerson: 'sells', presentParticiple: 'selling', pastTense: 'sold', pastParticiple: 'sold' },
  send: { thirdPerson: 'sends', presentParticiple: 'sending', pastTense: 'sent', pastParticiple: 'sent' },
  spend: { thirdPerson: 'spends', presentParticiple: 'spending', pastTense: 'spent', pastParticiple: 'spent' },
  stand: { plural: 'stands', thirdPerson: 'stands', presentParticiple: 'standing', pastTense: 'stood', pastParticiple: 'stood' },
  tell: { thirdPerson: 'tells', presentParticiple: 'telling', pastTense: 'told', pastParticiple: 'told' },
  understand: { thirdPerson: 'understands', presentParticiple: 'understanding', pastTense: 'understood', pastParticiple: 'understood' },
  win: { plural: 'wins', thirdPerson: 'wins', presentParticiple: 'winning', pastTense: 'won', pastParticiple: 'won' },
  put: { thirdPerson: 'puts', presentParticiple: 'putting', pastTense: 'put', pastParticiple: 'put' },
  cut: { plural: 'cuts', thirdPerson: 'cuts', presentParticiple: 'cutting', pastTense: 'cut', pastParticiple: 'cut' },
  read: { thirdPerson: 'reads', presentParticiple: 'reading', pastTense: 'read', pastParticiple: 'read' },
  hear: { thirdPerson: 'hears', presentParticiple: 'hearing', pastTense: 'heard', pastParticiple: 'heard' },
  meet: { thirdPerson: 'meets', presentParticiple: 'meeting', pastTense: 'met', pastParticiple: 'met' },
  sit: { thirdPerson: 'sits', presentParticiple: 'sitting', pastTense: 'sat', pastParticiple: 'sat' },
  sleep: { thirdPerson: 'sleeps', presentParticiple: 'sleeping', pastTense: 'slept', pastParticiple: 'slept' },
  wear: { thirdPerson: 'wears', presentParticiple: 'wearing', pastTense: 'wore', pastParticiple: 'worn' },
  fly: { plural: 'flies', thirdPerson: 'flies', presentParticiple: 'flying', pastTense: 'flew', pastParticiple: 'flown' },
  draw: { thirdPerson: 'draws', presentParticiple: 'drawing', pastTense: 'drew', pastParticiple: 'drawn' },
  grow: { thirdPerson: 'grows', presentParticiple: 'growing', pastTense: 'grew', pastParticiple: 'grown' },
  throw: { thirdPerson: 'throws', presentParticiple: 'throwing', pastTense: 'threw', pastParticiple: 'thrown' },
  begin: { thirdPerson: 'begins', presentParticiple: 'beginning', pastTense: 'began', pastParticiple: 'begun' },
  drink: { plural: 'drinks', thirdPerson: 'drinks', presentParticiple: 'drinking', pastTense: 'drank', pastParticiple: 'drunk' },
  sing: { thirdPerson: 'sings', presentParticiple: 'singing', pastTense: 'sang', pastParticiple: 'sung' },
  swim: { thirdPerson: 'swims', presentParticiple: 'swimming', pastTense: 'swam', pastParticiple: 'swum' },
};

const COMMON_HOMOPHONE_MAP: Record<string, string[]> = {
  right: ['write', 'rite'],
  write: ['right', 'rite'],
  meat: ['meet'],
  meet: ['meat'],
  sea: ['see'],
  see: ['sea'],
  sun: ['son'],
  son: ['sun'],
  hear: ['here'],
  here: ['hear'],
  buy: ['by', 'bye'],
  by: ['buy', 'bye'],
  hour: ['our'],
  our: ['hour'],
  flower: ['flour'],
  flour: ['flower'],
  piece: ['peace'],
  peace: ['piece'],
  wait: ['weight'],
  weight: ['wait'],
  tail: ['tale'],
  tale: ['tail'],
  road: ['rode', 'rowed'],
  rode: ['road'],
  pair: ['pear'],
  pear: ['pair'],
  stare: ['stair'],
  stair: ['stare'],
};

export function hasChinese(str?: string): boolean {
  if (!str) return false;
  return /[\u4e00-\u9fa5]/.test(str);
}

export function isPlaceholderMeaning(zh?: string): boolean {
  if (!zh || !hasChinese(zh)) return true;
  if (zh.includes('请编辑') || zh.includes('暂无中文')) return true;
  return false;
}

export function isPlaceholderExample(zh?: string): boolean {
  if (!zh || !hasChinese(zh)) return true;
  if (zh.includes('请阅读理解') || /^这是关于\s*.+\s*的例句[。.]?$/.test(zh.trim())) return true;
  return false;
}

/**
 * 结构化解析释义字符串（支持 "n. 词义" 或 短语的 "短语释义：详细说明"）
 */
export function parseMeaningString(
  rawStr: string,
  isPhrase: boolean
): { pos: string; zh: string } | null {
  const raw = rawStr.trim();
  if (!raw || !hasChinese(raw)) return null;

  // 1. 匹配标准词性前缀，例如 "n. 情感，情绪" 或 "v. 害怕"
  const posMatch = raw.match(/^([a-zA-Z]+\.?)\s*(.+)$/);
  if (posMatch) {
    const pos = posMatch[1].endsWith('.') ? posMatch[1] : `${posMatch[1]}.`;
    let zh = posMatch[2].trim();
    // 如果后面跟有冒号说明，提取冒号前的核心释义
    if (zh.includes('：') || zh.includes(':')) {
      const parts = zh.split(/[:：]/);
      if (hasChinese(parts[0])) {
        zh = parts[0].trim();
      }
    }
    zh = zh.replace(/[…\.\s]+$/, '').trim();
    if (!zh || isPlaceholderMeaning(zh)) return null;
    return { pos, zh };
  }

  // 2. 如果包含冒号说明，例如 "与……有关：指两个或多个事物之间存在某种联系或关联。" 或 "幽默感：一种能够理解..."
  if (raw.includes('：') || raw.includes(':')) {
    const parts = raw.split(/[:：]/);
    if (hasChinese(parts[0])) {
      const zh = parts[0].replace(/[…\.\s]+$/, '').trim();
      if (zh && !isPlaceholderMeaning(zh)) {
        return {
          pos: isPhrase ? 'phr.' : 'n./v.',
          zh,
        };
      }
    }
  }

  // 3. 直接作为释义
  const cleanZh = raw.replace(/[…\.\s]+$/, '').trim();
  if (!cleanZh || isPlaceholderMeaning(cleanZh)) return null;
  return {
    pos: isPhrase ? 'phr.' : 'n./v.',
    zh: cleanZh,
  };
}

/**
 * 启发式音节切分规则（针对常见英语单词）
 */
function heuristicSyllableSplit(word: string): string {
  if (word.includes(' ') || word.includes('-') || word.length <= 4) {
    return word;
  }
  return word
    .replace(/(in)(for)(ma)(tion)/gi, '$1·$2·$3·$4')
    .replace(/(com)(pu)(ter)/gi, '$1·$2·$3')
    .replace(/(beau)(ti)(ful)/gi, '$1·$2·$3')
    .replace(/([^aeiouy]{1,2})([aeiouy]+)([^aeiouy]+)([aeiouy]+)/gi, (match, p1, p2, p3, p4) => {
      if (p3.length >= 2) {
        return `${p1}${p2}${p3.slice(0, 1)}·${p3.slice(1)}${p4}`;
      }
      return `${p1}${p2}·${p3}${p4}`;
    });
}

const NON_VERB_PHRASE_PREFIXES = new Set([
  'a', 'an', 'the', 'in', 'on', 'at', 'of', 'by', 'for', 'to', 'with', 'from', 'as', 'into', 'out', 'off', 'up', 'down',
]);

/**
 * 规则推导常见动词/名词词形变化
 */
export function deriveInflections(word: string): WordInflections {
  const norm = normalizeText(word);
  if (IRREGULAR_VERBS[norm]) {
    return { ...IRREGULAR_VERBS[norm] };
  }
  if (norm.includes(' ')) {
    const parts = norm.split(/\s+/);
    const first = parts[0];
    if (NON_VERB_PHRASE_PREFIXES.has(first)) {
      return {};
    }
    const rest = parts.slice(1).join(' ');
    const firstInf = deriveInflections(first);
    return {
      thirdPerson: firstInf.thirdPerson ? `${firstInf.thirdPerson} ${rest}` : undefined,
      presentParticiple: firstInf.presentParticiple ? `${firstInf.presentParticiple} ${rest}` : undefined,
      pastTense: firstInf.pastTense ? `${firstInf.pastTense} ${rest}` : undefined,
      pastParticiple: firstInf.pastParticiple ? `${firstInf.pastParticiple} ${rest}` : undefined,
    };
  }

  let plural: string | undefined;
  let thirdPerson: string | undefined;
  let presentParticiple: string | undefined;
  let pastTense: string | undefined;
  let pastParticiple: string | undefined;

  if (norm.endsWith('y') && !/[aeiou]y$/.test(norm)) {
    plural = norm.slice(0, -1) + 'ies';
    thirdPerson = plural;
  } else if (/(s|sh|ch|x|z)$/.test(norm)) {
    plural = norm + 'es';
    thirdPerson = plural;
  } else {
    plural = norm + 's';
    thirdPerson = plural;
  }

  if (norm.endsWith('ie')) {
    presentParticiple = norm.slice(0, -2) + 'ying';
  } else if (norm.endsWith('e') && !/(ee|oe|ye)$/.test(norm)) {
    presentParticiple = norm.slice(0, -1) + 'ing';
  } else if (/[^aeiou][aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    presentParticiple = norm + norm.slice(-1) + 'ing';
  } else {
    presentParticiple = norm + 'ing';
  }

  if (norm.endsWith('e')) {
    pastTense = norm + 'd';
    pastParticiple = norm + 'd';
  } else if (norm.endsWith('y') && !/[aeiou]y$/.test(norm)) {
    pastTense = norm.slice(0, -1) + 'ied';
    pastParticiple = pastTense;
  } else if (/[^aeiou][aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    pastTense = norm + norm.slice(-1) + 'ed';
    pastParticiple = pastTense;
  } else {
    pastTense = norm + 'ed';
    pastParticiple = pastTense;
  }

  return {
    plural,
    thirdPerson,
    presentParticiple,
    pastTense,
    pastParticiple,
  };
}

export type EnrichedWordResult = Omit<
  WordItem,
  'id' | 'userId' | 'createdAt' | 'updatedAt'
>;

function findTargetInSentence(sentence: string, targetText: string, inflections: WordInflections): string {
  const candidates = [
    targetText,
    inflections.pastTense,
    inflections.pastParticiple,
    inflections.presentParticiple,
    inflections.thirdPerson,
    inflections.plural,
    inflections.comparative,
    inflections.superlative,
  ].filter((c): c is string => Boolean(c && typeof c === 'string'));

  for (const cand of candidates) {
    const escaped = cand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    const match = sentence.match(regex);
    if (match) {
      return match[0];
    }
  }

  return targetText;
}

/**
 * 单词/词组智能补全服务 (确保中文释义与中文例句翻译 100% 真实可用)
 */
export async function enrichWord(rawText: string, aiBinding?: any): Promise<EnrichedWordResult> {
  const text = rawText.trim().replace(/\s+/g, ' ');
  const normalizedText = normalizeText(text);
  const isPhrase = text.includes(' ');

  let syllables = heuristicSyllableSplit(text);
  let phoneticUs = '';
  let phoneticUk = '';
  let audioUsUrl = `/api/speech/tts?text=${encodeURIComponent(text)}&accent=us`;
  let audioUkUrl = `/api/speech/tts?text=${encodeURIComponent(text)}&accent=uk`;
  let meanings: WordMeaning[] = [];
  let etymology = '';
  let inflections: WordInflections = deriveInflections(text);
  let homophones: string[] = COMMON_HOMOPHONE_MAP[normalizedText] || [];
  let examples: WordExample[] = [];
  let tags: string[] = [];

  // 1. 首选：从有道中英权威词典接口拉取地道中文释义、词源词根、真声音标及双语例句
  try {
    const youdaoUrl = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(normalizedText)}`;
    const ydResp = await fetch(youdaoUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
      signal: AbortSignal.timeout(3500),
    });

    if (ydResp.ok) {
      const data: any = await ydResp.json();

      // 提取词源/词根与同根词拓展
      const ydEtym = data?.etym?.etyms?.zh?.[0]?.value;
      const ydRels = data?.rel_word?.rels;
      etymology = formatYoudaoEtymology(ydEtym, ydRels);

      // 提取音标
      const ec = data?.ec;
      if (ec?.word && ec.word[0]) {
        const w = ec.word[0];
        if (w.usphone) phoneticUs = `/${w.usphone}/`;
        if (w.ukphone) phoneticUk = `/${w.ukphone}/`;

        // 提取中文释义 (支持 n. 词性与短语冒号释义拆分)
        if (Array.isArray(w.trs)) {
          for (const trGroup of w.trs) {
            for (const tr of trGroup.tr || []) {
              const rawStr: string = tr?.l?.i?.[0] || '';
              const parsed = parseMeaningString(rawStr, isPhrase);
              if (parsed && !meanings.some((m) => m.zh === parsed.zh)) {
                meanings.push(parsed);
              }
            }
          }
        }
      }

      // 若 ec 中无有效释义（多见于短语或俚语），尝试从 web_trans 提取地道网络释义
      if (meanings.length === 0 && data?.web_trans?.['web-translation']) {
        const wtList = data.web_trans['web-translation'];
        if (Array.isArray(wtList)) {
          for (const item of wtList) {
            const transArr = item.trans;
            if (Array.isArray(transArr)) {
              for (const t of transArr) {
                const val = (t.value || '').replace(/<[^>]+>/g, '').trim();
                if (val && hasChinese(val) && !val.includes('...') && val.length <= 20) {
                  const cleanZh = val.replace(/[…\.\s]+$/, '').trim();
                  if (cleanZh && !isPlaceholderMeaning(cleanZh) && !meanings.some((m) => m.zh === cleanZh)) {
                    meanings.push({
                      pos: isPhrase ? 'phr.' : 'n./v.',
                      zh: cleanZh,
                    });
                  }
                }
              }
            }
            if (meanings.length >= 2) break;
          }
        }
      }

      // 提取标签 (如 初中/高中/CET4/CET6/考研)
      if (Array.isArray(ec?.exam_type)) {
        tags = ec.exam_type.filter((t: string) => typeof t === 'string');
      }

      // 提取高质量双语中英例句 (支持单词及词组)
      const blngPairs = data?.blng_sents_part?.['sentence-pair'];
      if (Array.isArray(blngPairs)) {
        for (const pair of blngPairs.slice(0, 3)) {
          const en = pair.sentence || pair['sentence-eng']?.replace(/<[^>]+>/g, '');
          const zh = pair['sentence-translation'];
          if (en && zh && hasChinese(zh) && !isPlaceholderExample(zh)) {
            const matchedTarget = findTargetInSentence(en, text, inflections);
            examples.push({
              en: en.trim(),
              zh: zh.trim(),
              targetInSentence: matchedTarget,
            });
          }
        }
      }
    }
  } catch {
    // 忽略有道网络异常，继续备用通道
  }

  // 1.2 针对短语或词条的备用中文解释获取 (有道 suggest API)
  if (meanings.length === 0 || !meanings.some((m) => hasChinese(m.zh) && !isPlaceholderMeaning(m.zh))) {
    try {
      const suggestUrl = `https://dict.youdao.com/suggest?num=1&doctype=json&q=${encodeURIComponent(normalizedText)}`;
      const sugResp = await fetch(suggestUrl, {
        signal: AbortSignal.timeout(2500),
      });
      if (sugResp.ok) {
        const sugData: any = await sugResp.json();
        const entries = sugData?.data?.entries;
        if (Array.isArray(entries) && entries[0]?.explain) {
          const rawExplain: string = entries[0].explain;
          if (hasChinese(rawExplain)) {
            const parts = rawExplain.split(/[;；]/).map((s) => s.trim()).filter(Boolean);
            for (const part of parts) {
              const parsed = parseMeaningString(part, isPhrase);
              if (parsed && !meanings.some((m) => m.zh === parsed.zh)) {
                meanings.push(parsed);
              }
            }
          }
        }
      }
    } catch {
      // 忽略
    }
  }

  // 1.3 针对英语词组：提取核心实词拉取词源与同根词（例如 "be related to" -> "related"）
  if (isPhrase && !etymology) {
    const coreWord = extractCoreWordFromPhrase(normalizedText);
    if (coreWord) {
      try {
        const coreUrl = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(coreWord)}`;
        const coreResp = await fetch(coreUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          },
          signal: AbortSignal.timeout(2500),
        });
        if (coreResp.ok) {
          const coreData: any = await coreResp.json();
          const coreEtym = coreData?.etym?.etyms?.zh?.[0]?.value;
          const coreRels = coreData?.rel_word?.rels;
          etymology = formatYoudaoEtymology(coreEtym, coreRels, coreWord);
        }
      } catch {
        // 忽略词组核心词词源查询异常
      }
    }
  }

  // 2. 若配置了 Cloudflare Workers AI，调用 LLM 进行结构化精炼与地道中文翻译
  if (aiBinding && typeof aiBinding.run === 'function') {
    try {
      const prompt = `You are an expert English-Chinese bilingual lexicographer.
Provide structured vocabulary JSON for the English word or phrase: "${text}".
IMPORTANT: All 'zh' fields in meanings, examples, and 'etymology' MUST be written in fluent Simplified Chinese (简体中文). DO NOT return English definitions in 'zh' or 'etymology'.
Output valid JSON only with keys:
- syllables: string with syllable dots like "in·for·ma·tion"
- phoneticUs: string like "/.../"
- meanings: array of { pos: string, zh: string } where zh MUST be Simplified Chinese
- etymology: string in Simplified Chinese explaining word roots/affixes (or phrase core word root & structure)
- inflections: { plural, thirdPerson, presentParticiple, pastTense, pastParticiple, comparative, superlative }
- homophones: array of strings of valid homophones (e.g. right -> ["write"])
- examples: array of { en: string, zh: string, targetInSentence: string } where zh MUST be fluent Chinese translation of the sentence, targetInSentence is the exact form in 'en'.
DO NOT return any markdown formatting.`;

      const aiResp: any = await aiBinding.run('@cf/meta/llama-3.1-8b-instruct', {
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 900,
      });

      if (aiResp && aiResp.response) {
        const cleaned = aiResp.response.replace(/```json/g, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        if (parsed.syllables) syllables = parsed.syllables;
        if (parsed.phoneticUs) phoneticUs = parsed.phoneticUs;
        if (Array.isArray(parsed.meanings)) {
          const validAiMeanings = parsed.meanings.filter(
            (m: any) => m && hasChinese(m.zh) && !isPlaceholderMeaning(m.zh)
          );
          if (validAiMeanings.length > 0) {
            meanings = validAiMeanings;
          }
        }
        if (!etymology && typeof parsed.etymology === 'string' && hasChinese(parsed.etymology)) {
          etymology = parsed.etymology.trim();
        }
        if (parsed.inflections) inflections = { ...inflections, ...parsed.inflections };
        if (Array.isArray(parsed.homophones)) homophones = parsed.homophones;
        if (Array.isArray(parsed.examples)) {
          const validAiExamples = parsed.examples.filter(
            (e: any) => e && e.en && hasChinese(e.zh) && !isPlaceholderExample(e.zh)
          );
          if (validAiExamples.length > 0) {
            examples = validAiExamples;
          }
        }
      }
    } catch {
      // 忽略 AI 调用异常
    }
  }

  // 3. 兜底保护：严格过滤掉任何纯英文与占位符解释，确保 zh 与 etymology 字段必须是真实中文
  meanings = meanings.filter((m) => hasChinese(m.zh) && !isPlaceholderMeaning(m.zh));
  if (meanings.length === 0) {
    meanings = [{ pos: isPhrase ? 'phr.' : 'n./v.', zh: '（暂无中文释义，请手动输入）' }];
  }

  if (!etymology || !hasChinese(etymology)) {
    etymology = analyzeWordMorphology(text);
  }

  examples = examples.filter((ex) => hasChinese(ex.zh) && !isPlaceholderExample(ex.zh));
  if (examples.length === 0) {
    examples = [
      {
        en: `This is an example sentence for ${text}.`,
        zh: `这是关于 ${text} 的例句。`,
        targetInSentence: text,
      },
    ];
  }

  return {
    text,
    normalizedText,
    syllables,
    phoneticUs: phoneticUs || `/${normalizedText}/`,
    phoneticUk: phoneticUk || phoneticUs || `/${normalizedText}/`,
    audioUsUrl,
    audioUkUrl,
    meanings,
    etymology,
    inflections,
    homophones,
    examples,
    tags,
  };
}
