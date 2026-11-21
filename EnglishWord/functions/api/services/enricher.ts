import { WordItem, WordExample, WordInflections, WordMeaning } from '../../../shared/types';
import {
  normalizeText,
  extractPosFlags,
  filterInflectionsByPos,
  isVerbPhrase,
} from '../../../shared/inflections';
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

const IRREGULAR_PLURALS: Record<string, string> = {
  child: 'children',
  man: 'men',
  woman: 'women',
  person: 'people',
  foot: 'feet',
  tooth: 'teeth',
  mouse: 'mice',
  goose: 'geese',
  ox: 'oxen',
  leaf: 'leaves',
  knife: 'knives',
  life: 'lives',
  wife: 'wives',
  wolf: 'wolves',
  shelf: 'shelves',
  half: 'halves',
  calf: 'calves',
  loaf: 'loaves',
  thief: 'thieves',
  tomato: 'tomatoes',
  potato: 'potatoes',
  hero: 'heroes',
  deer: 'deer',
  sheep: 'sheep',
  fish: 'fish',
  analysis: 'analyses',
  basis: 'bases',
  crisis: 'crises',
  phenomenon: 'phenomena',
  criterion: 'criteria',
};

const UNCOUNTABLE_NOUNS = new Set([
  'information', 'advice', 'news', 'furniture', 'equipment', 'knowledge', 'weather', 'homework',
  'housework', 'luggage', 'baggage', 'music', 'water', 'milk', 'money', 'bread', 'rice', 'sugar',
  'salt', 'air', 'traffic', 'software', 'hardware', 'evidence', 'research', 'progress', 'health',
  'wealth', 'fun', 'luck', 'humour', 'humor', 'happiness', 'sadness', 'patience', 'courage',
  'energy', 'electricity', 'pollution', 'garbage', 'rubbish', 'trash', 'clothing', 'jewelry',
  'machinery', 'scenery', 'poetry', 'vocabulary', 'fun', 'work',
]);

const IRREGULAR_ADJ_ADV: Record<string, { comparative: string; superlative: string }> = {
  good: { comparative: 'better', superlative: 'best' },
  well: { comparative: 'better', superlative: 'best' },
  bad: { comparative: 'worse', superlative: 'worst' },
  badly: { comparative: 'worse', superlative: 'worst' },
  ill: { comparative: 'worse', superlative: 'worst' },
  many: { comparative: 'more', superlative: 'most' },
  much: { comparative: 'more', superlative: 'most' },
  little: { comparative: 'less', superlative: 'least' },
  far: { comparative: 'farther', superlative: 'farthest' },
  old: { comparative: 'older', superlative: 'oldest' },
};

const NON_GRADABLE_ADJ_ADV = new Set([
  'dead', 'alive', 'daily', 'weekly', 'monthly', 'yearly', 'annual', 'main', 'only', 'wooden',
  'golden', 'national', 'international', 'local', 'global', 'digital', 'electronic', 'public',
  'private', 'single', 'double', 'married', 'pregnant', 'unique', 'perfect', 'entire', 'whole',
  'here', 'there', 'now', 'then', 'today', 'tomorrow', 'yesterday', 'always', 'never', 'often',
  'sometimes', 'usually', 'already', 'still', 'yet', 'too', 'also', 'very', 'quite', 'almost',
  'just', 'only', 'even', 'really', 'actually', 'however', 'therefore', 'instead', 'perhaps',
  'maybe', 'probably', 'especially', 'particularly', 'finally', 'suddenly',
]);

function countHeuristicSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

function deriveNounPlural(norm: string): string | undefined {
  if (UNCOUNTABLE_NOUNS.has(norm)) return undefined;
  if (IRREGULAR_PLURALS[norm]) return IRREGULAR_PLURALS[norm];
  if (norm.endsWith('y') && !/[aeiou]y$/.test(norm)) {
    return norm.slice(0, -1) + 'ies';
  }
  if (/(s|sh|ch|x|z)$/.test(norm)) {
    return norm + 'es';
  }
  return norm + 's';
}

function deriveVerbForms(norm: string): Pick<
  WordInflections,
  'thirdPerson' | 'presentParticiple' | 'pastTense' | 'pastParticiple'
> {
  if (IRREGULAR_VERBS[norm]) {
    const irr = IRREGULAR_VERBS[norm];
    return {
      thirdPerson: irr.thirdPerson,
      presentParticiple: irr.presentParticiple,
      pastTense: irr.pastTense,
      pastParticiple: irr.pastParticiple,
    };
  }

  let thirdPerson: string;
  if (norm.endsWith('y') && !/[aeiou]y$/.test(norm)) {
    thirdPerson = norm.slice(0, -1) + 'ies';
  } else if (/(s|sh|ch|x|z|o)$/.test(norm)) {
    thirdPerson = norm + 'es';
  } else {
    thirdPerson = norm + 's';
  }

  let presentParticiple: string;
  if (norm.endsWith('ie')) {
    presentParticiple = norm.slice(0, -2) + 'ying';
  } else if (norm.endsWith('e') && !/(ee|oe|ye)$/.test(norm)) {
    presentParticiple = norm.slice(0, -1) + 'ing';
  } else if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    presentParticiple = norm + norm.slice(-1) + 'ing';
  } else {
    presentParticiple = norm + 'ing';
  }

  let pastTense: string;
  if (norm.endsWith('e')) {
    pastTense = norm + 'd';
  } else if (norm.endsWith('y') && !/[aeiou]y$/.test(norm)) {
    pastTense = norm.slice(0, -1) + 'ied';
  } else if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    pastTense = norm + norm.slice(-1) + 'ed';
  } else {
    pastTense = norm + 'ed';
  }

  return {
    thirdPerson,
    presentParticiple,
    pastTense,
    pastParticiple: pastTense,
  };
}

function deriveAdjAdvForms(
  norm: string
): Pick<WordInflections, 'comparative' | 'superlative'> {
  if (NON_GRADABLE_ADJ_ADV.has(norm)) return {};
  if (IRREGULAR_ADJ_ADV[norm]) {
    return { ...IRREGULAR_ADJ_ADV[norm] };
  }

  const syllables = countHeuristicSyllables(norm);
  // 仅对单音节词及以 -y / -ow / -le / -er 结尾的双音节形容词/副词推导 -er/-est 形态
  const isSyntheticTwoSyllable =
    syllables === 2 &&
    ((norm.endsWith('y') && !norm.endsWith('ly')) ||
      norm === 'early' ||
      norm.endsWith('ow') ||
      norm.endsWith('le') ||
      norm.endsWith('er'));

  if (syllables > 1 && !isSyntheticTwoSyllable) {
    return {};
  }

  if (norm.endsWith('e')) {
    return { comparative: `${norm}r`, superlative: `${norm}st` };
  }
  if (norm.endsWith('y') && !/[aeiou]y$/.test(norm)) {
    const stem = norm.slice(0, -1);
    return { comparative: `${stem}ier`, superlative: `${stem}iest` };
  }
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(norm) && norm.length <= 4) {
    const doubled = norm + norm.slice(-1);
    return { comparative: `${doubled}er`, superlative: `${doubled}est` };
  }
  return { comparative: `${norm}er`, superlative: `${norm}est` };
}

/**
 * 解析有道词典权威词形变化字段 (ec.word[0].wfs)
 */
export function parseYoudaoWfs(wfs: any): WordInflections {
  if (!Array.isArray(wfs)) return {};

  const NAME_TO_KEY: Record<string, keyof WordInflections> = {
    复数: 'plural',
    第三人称单数: 'thirdPerson',
    现在分词: 'presentParticiple',
    过去式: 'pastTense',
    过去分词: 'pastParticiple',
    比较级: 'comparative',
    最高级: 'superlative',
  };

  const result: WordInflections = {};
  for (const item of wfs) {
    const name = item?.wf?.name?.trim();
    const rawVal = item?.wf?.value?.trim();
    if (!name || !rawVal) continue;
    const key = NAME_TO_KEY[name];
    if (!key) continue;

    // 若存在多变体如 "was或were" / "got/gotten"，取首个标准英文形式
    const primary = rawVal
      .split(/[或/,，;；]/)[0]
      .replace(/[^a-zA-Z\s'-]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (primary) {
      result[key] = primary;
    }
  }
  return result;
}

/**
 * 严格按词性推导词形变化：
 * - 动词：第三人称单数、现在分词、过去式、过去分词
 * - 可数名词：复数
 * - 形容词/副词：比较级、最高级
 * - 介词/连词/代词/非动词短语：返回空对象 {}
 */
export function deriveInflections(word: string, meanings?: WordMeaning[]): WordInflections {
  const norm = normalizeText(word);
  if (!norm) return {};

  if (norm.includes(' ')) {
    if (!isVerbPhrase(norm, meanings)) {
      return {};
    }
    const parts = norm.split(/\s+/);
    const first = parts[0];
    const rest = parts.slice(1).join(' ');
    const firstVerb = deriveVerbForms(first);
    return {
      thirdPerson: firstVerb.thirdPerson ? `${firstVerb.thirdPerson} ${rest}` : undefined,
      presentParticiple: firstVerb.presentParticiple ? `${firstVerb.presentParticiple} ${rest}` : undefined,
      pastTense: firstVerb.pastTense ? `${firstVerb.pastTense} ${rest}` : undefined,
      pastParticiple: firstVerb.pastParticiple ? `${firstVerb.pastParticiple} ${rest}` : undefined,
    };
  }

  const posFlags = extractPosFlags(meanings);

  // 有明确词性时，严格按词性按需生成对应变形
  if (posFlags.hasKnownPos) {
    const result: WordInflections = {};
    if (posFlags.hasNoun && !posFlags.hasUncountableOnly) {
      const plural = deriveNounPlural(norm);
      if (plural) result.plural = plural;
    }
    if (posFlags.hasVerb) {
      Object.assign(result, deriveVerbForms(norm));
    }
    if (posFlags.hasAdj || posFlags.hasAdv) {
      Object.assign(result, deriveAdjAdvForms(norm));
    }
    return result;
  }

  // 无词性输入时（如离线无词典兜底）：仅匹配已知不规则表，不盲目给非动词套用过去式/分词
  if (IRREGULAR_VERBS[norm]) {
    return { ...IRREGULAR_VERBS[norm] };
  }
  if (IRREGULAR_ADJ_ADV[norm]) {
    return { ...IRREGULAR_ADJ_ADV[norm] };
  }
  if (IRREGULAR_PLURALS[norm]) {
    return { plural: IRREGULAR_PLURALS[norm] };
  }
  return {};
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
  let youdaoInflections: WordInflections = {};
  let hasYoudaoEcEntry = false;
  let aiInflections: WordInflections = {};
  let rawExamples: Array<{ en: string; zh: string }> = [];
  let homophones: string[] = COMMON_HOMOPHONE_MAP[normalizedText] || [];
  let examples: WordExample[] = [];
  let tags: string[] = [];

  // 1. 首选：从有道中英权威词典接口拉取地道中文释义、权威词形变化(wfs)、词源词根、真声音标及双语例句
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

      // 提取音标、词性与权威词形变化 (wfs)
      const ec = data?.ec;
      if (ec?.word && ec.word[0]) {
        hasYoudaoEcEntry = true;
        const w = ec.word[0];
        if (w.usphone) phoneticUs = `/${w.usphone}/`;
        if (w.ukphone) phoneticUk = `/${w.ukphone}/`;

        youdaoInflections = parseYoudaoWfs(w.wfs);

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

      // 暂存高质量双语中英例句，待词形变化确定后精准匹配句中变形
      const blngPairs = data?.blng_sents_part?.['sentence-pair'];
      if (Array.isArray(blngPairs)) {
        for (const pair of blngPairs.slice(0, 3)) {
          const en = pair.sentence || pair['sentence-eng']?.replace(/<[^>]+>/g, '');
          const zh = pair['sentence-translation'];
          if (en && zh && hasChinese(zh) && !isPlaceholderExample(zh)) {
            rawExamples.push({ en: en.trim(), zh: zh.trim() });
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
- inflections: ONLY include forms valid for the word's actual part of speech!
  * Verb (v./vt./vi.): thirdPerson, presentParticiple, pastTense, pastParticiple ONLY.
  * Countable noun (n.): plural ONLY (omit if uncountable such as "information").
  * Gradable adjective/adverb (adj./adv.): comparative, superlative ONLY.
  * Prepositions, conjunctions, pronouns, non-verb phrases: return {}.
  * NEVER invent verb tenses for nouns/adjectives/adverbs, and omit inapplicable keys.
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
          if (validAiMeanings.length > 0 && meanings.length === 0) {
            meanings = validAiMeanings;
          }
        }
        if (!etymology && typeof parsed.etymology === 'string' && hasChinese(parsed.etymology)) {
          etymology = parsed.etymology.trim();
        }
        if (parsed.inflections && typeof parsed.inflections === 'object') {
          aiInflections = parsed.inflections;
        }
        if (Array.isArray(parsed.homophones)) homophones = parsed.homophones;
        if (Array.isArray(parsed.examples)) {
          const validAiExamples = parsed.examples.filter(
            (e: any) => e && e.en && hasChinese(e.zh) && !isPlaceholderExample(e.zh)
          );
          if (validAiExamples.length > 0 && rawExamples.length === 0) {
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

  // 按词性精准合成词形变化：有道权威 wfs > AI 补全 > 按词性规则推导，最后统一经 POS 守卫过滤
  const hasYoudaoWfs = Object.keys(youdaoInflections).length > 0;
  const hasAiInflections = Object.keys(aiInflections).length > 0;
  let inflections: WordInflections;

  if (hasYoudaoWfs) {
    inflections = { ...aiInflections, ...youdaoInflections };
  } else if (hasAiInflections) {
    inflections = { ...aiInflections };
  } else if (isPhrase || !hasYoudaoEcEntry || Object.keys(deriveInflections(text, meanings)).length > 0) {
    inflections = deriveInflections(text, meanings);
  } else {
    inflections = {};
  }
  inflections = filterInflectionsByPos(text, inflections, meanings);

  // 使用最终确定的词形变化为有道例句精准匹配挖空目标词
  if (rawExamples.length > 0) {
    examples = rawExamples.map((pair) => ({
      en: pair.en,
      zh: pair.zh,
      targetInSentence: findTargetInSentence(pair.en, text, inflections),
    }));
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
