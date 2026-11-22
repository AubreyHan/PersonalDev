import { normalizeText } from './inflections';

export function isHomophoneMatch(
  input: string,
  target: string,
  homophones: string[] = []
): boolean {
  const normInput = normalizeText(input);
  const normTarget = normalizeText(target);

  if (normInput === normTarget) {
    return false;
  }

  return homophones.some((h) => normalizeText(h) === normInput);
}

/**
 * 判断已键入的前缀是否为合法同音异义词的前缀（用于盲打听写时识别并允许键入同音词）
 */
export function isHomophonePrefix(
  prefix: string,
  target: string,
  homophones: string[] = []
): boolean {
  const normPrefix = normalizeText(prefix);
  const normTarget = normalizeText(target);

  if (!normPrefix) return false;

  return homophones.some((h) => {
    const normH = normalizeText(h);
    return normH !== normTarget && normH.startsWith(normPrefix);
  });
}

export function levenshteinDistance(s1: string, s2: string): number {
  const m = s1.length;
  const n = s2.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
  }

  return dp[m][n];
}

export interface PronunciationScoreResult {
  score: number;
  isAccurate: boolean;
  cleanTarget: string;
  cleanRecognized: string;
}

/**
 * 强制提取语音识别结果中的纯英文内容，过滤中文/日韩等非英文干扰字符
 */
export function extractEnglishSpeechText(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return '';
  const cleaned = rawText
    .replace(/[^a-zA-Z0-9\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[a-zA-Z0-9]/.test(cleaned) ? cleaned : '';
}

const BUILTIN_HOMOPHONE_GROUPS: string[][] = [
  ['course', 'coarse', 'cores'],
  ['right', 'write', 'rite', 'wright'],
  ['sea', 'see'],
  ['sun', 'son'],
  ['hear', 'here'],
  ['buy', 'by', 'bye'],
  ['hour', 'our'],
  ['flower', 'flour'],
  ['piece', 'peace'],
  ['wait', 'weight'],
  ['tail', 'tale'],
  ['road', 'rode', 'rowed'],
  ['pair', 'pear', 'pare'],
  ['stare', 'stair'],
  ['meat', 'meet'],
  ['weather', 'whether'],
  ['their', 'there', 'theyre'],
  ['two', 'to', 'too'],
  ['four', 'for', 'fore'],
  ['one', 'won'],
  ['eight', 'ate'],
  ['know', 'no'],
  ['new', 'knew'],
  ['week', 'weak'],
  ['wood', 'would'],
  ['blue', 'blew'],
  ['plain', 'plane'],
  ['brake', 'break'],
  ['mail', 'male'],
  ['allowed', 'aloud'],
  ['bored', 'board'],
  ['passed', 'past'],
  ['threw', 'through'],
  ['wear', 'where'],
  ['whole', 'hole'],
  ['scene', 'seen'],
  ['sent', 'scent', 'cent'],
  ['sight', 'site', 'cite'],
  ['sole', 'soul'],
  ['sum', 'some'],
  ['role', 'roll'],
  ['root', 'route'],
  ['suite', 'sweet'],
  ['fair', 'fare'],
  ['heal', 'heel'],
  ['knight', 'night'],
  ['knot', 'not'],
  ['made', 'maid'],
  ['main', 'mane'],
  ['none', 'nun'],
  ['pain', 'pane'],
  ['pause', 'paws'],
  ['peak', 'peek'],
  ['pore', 'pour'],
  ['pray', 'prey'],
  ['profit', 'prophet'],
  ['rain', 'reign', 'rein'],
  ['raise', 'rays'],
  ['read', 'red'],
  ['sail', 'sale'],
  ['seam', 'seem'],
  ['sew', 'so', 'sow'],
  ['soar', 'sore'],
  ['stake', 'steak'],
  ['steal', 'steel'],
  ['principal', 'principle'],
  ['waist', 'waste'],
  ['way', 'weigh'],
  ['which', 'witch'],
  ['whose', 'whos'],
  ['vary', 'very'],
  ['die', 'dye'],
  ['blew', 'blue'],
  ['cell', 'sell'],
  ['dear', 'deer'],
  ['desert', 'dessert'],
  ['dual', 'duel'],
  ['earn', 'urn'],
  ['find', 'fined'],
  ['flew', 'flu', 'flue'],
  ['great', 'grate'],
  ['grown', 'groan'],
  ['guessed', 'guest'],
  ['hair', 'hare'],
  ['hall', 'haul'],
  ['higher', 'hire'],
  ['idle', 'idol'],
  ['loan', 'lone'],
  ['morning', 'mourning'],
  ['muscle', 'mussel'],
  ['patience', 'patients'],
  ['pedal', 'peddle'],
  ['pole', 'poll'],
  ['presence', 'presents'],
  ['ring', 'wring'],
  ['shone', 'shown'],
  ['side', 'sighed'],
  ['stationary', 'stationery'],
  ['tea', 'tee'],
  ['team', 'teem'],
  ['throne', 'thrown'],
  ['tide', 'tied'],
  ['toe', 'tow'],
  ['vain', 'vein', 'vane'],
  ['wail', 'whale'],
  ['warn', 'worn'],
];

const HOMOPHONE_LOOKUP = new Map<string, Set<string>>();
for (const group of BUILTIN_HOMOPHONE_GROUPS) {
  for (const word of group) {
    let set = HOMOPHONE_LOOKUP.get(word);
    if (!set) {
      set = new Set<string>();
      HOMOPHONE_LOOKUP.set(word, set);
    }
    for (const peer of group) {
      if (peer !== word) set.add(peer);
    }
  }
}

const NUMBER_TOKEN_MAP: Record<string, string> = {
  '0': 'zero',
  '1': 'one',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
  '10': 'ten',
  '11': 'eleven',
  '12': 'twelve',
  '13': 'thirteen',
  '14': 'fourteen',
  '15': 'fifteen',
  '16': 'sixteen',
  '17': 'seventeen',
  '18': 'eighteen',
  '19': 'nineteen',
  '20': 'twenty',
  '100': 'hundred',
  '1000': 'thousand',
  '1000000': 'million',
  '1000000000': 'billion',
};

const UK_TO_US_MAP: Record<string, string> = {
  humour: 'humor',
  colour: 'color',
  favour: 'favor',
  flavour: 'flavor',
  honour: 'honor',
  labour: 'labor',
  neighbour: 'neighbor',
  rumour: 'rumor',
  behaviour: 'behavior',
  centre: 'center',
  theatre: 'theater',
  metre: 'meter',
  litre: 'liter',
  fibre: 'fiber',
  grey: 'gray',
  realise: 'realize',
  organise: 'organize',
  recognise: 'recognize',
  apologise: 'apologize',
  analyse: 'analyze',
  travelling: 'traveling',
  travelled: 'traveled',
  cancelled: 'canceled',
  programme: 'program',
  defence: 'defense',
  offence: 'offense',
  licence: 'license',
  practise: 'practice',
  catalogue: 'catalog',
  dialogue: 'dialog',
  cheque: 'check',
  tyre: 'tire',
};

function sanitizeSpeechString(raw: string): string {
  // 先去掉数字中的千分位逗号 (如 "1,000,000" -> "1000000")
  const noNumCommas = raw.replace(/(\d),(\d)/g, '$1$2');
  return normalizeText(noNumCommas)
    .replace(/[-']/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSpokenTokens(cleaned: string): string {
  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((tok) => {
      if (NUMBER_TOKEN_MAP[tok]) return NUMBER_TOKEN_MAP[tok];
      if (UK_TO_US_MAP[tok]) return UK_TO_US_MAP[tok];
      return tok;
    })
    .join(' ');
}

/**
 * 展开词典常见口语缩写（如 "be likely to do sth." -> "be likely to do something"），
 * 确保学习者正常读出完整单词时拿到满分
 */
function buildTargetVariants(cleanTarget: string): string[] {
  const base = normalizeSpokenTokens(cleanTarget);
  const variants = new Set<string>([base]);

  if (/\bsth\b/.test(base)) {
    variants.add(base.replace(/\bsth\b/g, 'something'));
  }
  if (/\bsb\b/.test(base)) {
    variants.add(base.replace(/\bsb\b/g, 'somebody'));
    variants.add(base.replace(/\bsb\b/g, 'someone'));
  }
  if (/\boneself\b/.test(base)) {
    variants.add(base.replace(/\boneself\b/g, 'yourself'));
    variants.add(base.replace(/\boneself\b/g, 'myself'));
  }
  if (/\bone s\b/.test(base)) {
    variants.add(base.replace(/\bone s\b/g, 'your'));
    variants.add(base.replace(/\bone s\b/g, 'my'));
  }

  return Array.from(variants);
}

/**
 * 轻量英文发音音素骨架编码（类 Metaphone）：
 * 将同音拼写变体（如 drought/drout、flood/flud、course/coarse、blame/blaim、finance/finanse）映射至统一音素键
 */
export function toEnglishPhoneticKey(word: string): string {
  let s = normalizeSpokenTokens(sanitizeSpeechString(word)).replace(/\s+/g, '');
  if (!s) return '';

  // 常见词首静音字母与字母组合
  s = s
    .replace(/^kn/, 'n')
    .replace(/^wr/, 'r')
    .replace(/^gn/, 'n')
    .replace(/^ps/, 's')
    .replace(/^wh/, 'w')
    .replace(/^x/, 'z');

  // 词中/词尾常见音素规则
  s = s
    .replace(/ough$/g, 'o')
    .replace(/ough(?=t)/g, 'o')
    .replace(/igh/g, 'i')
    .replace(/eigh/g, 'a')
    .replace(/([aeiou])gh/g, '$1')
    .replace(/ph/g, 'f')
    .replace(/tion/g, 'xn')
    .replace(/sion/g, 'xn')
    .replace(/cial/g, 'xl')
    .replace(/tial/g, 'xl')
    .replace(/sh/g, 'x')
    .replace(/ch/g, 'x')
    .replace(/tch/g, 'x')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/q/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/dge/g, 'j')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/mb$/g, 'm')
    .replace(/bt$/g, 't')
    .replace(/z/g, 's')
    .replace(/x/g, 'ks');

  // 去掉词尾不发音的 e（长度 > 2）
  if (s.length > 2 && s.endsWith('e') && !/[aeiou]e$/.test(s)) {
    s = s.slice(0, -1);
  }

  // 合并等价元音组合
  s = s
    .replace(/ee|ea|ie|ei/g, 'i')
    .replace(/oo|ou|ow|ew/g, 'u')
    .replace(/ai|ay|ey/g, 'a')
    .replace(/oa|oe|au|aw/g, 'o')
    .replace(/y/g, 'i');

  // 折叠连续重复字母
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

function scoreSinglePair(target: string, recognized: string, extraHomophones: string[]): number {
  if (!recognized) return 0;

  // 1. 精确匹配（含去空格连读如 "heat wave" vs "heatwave"）
  if (
    target === recognized ||
    target.replace(/\s+/g, '') === recognized.replace(/\s+/g, '')
  ) {
    return 100;
  }

  // 2. 合法同音异义词直接给满分（如 course/coarse、right/write、weather/whether）
  if (!target.includes(' ') && !recognized.includes(' ')) {
    const builtinPeers = HOMOPHONE_LOOKUP.get(target);
    if (builtinPeers?.has(recognized)) {
      return 100;
    }
    if (extraHomophones.some((h) => sanitizeSpeechString(h) === recognized)) {
      return 100;
    }
  }

  // 3. 字符编辑距离相似度
  const maxLen = Math.max(target.length, recognized.length);
  const charDist = levenshteinDistance(target, recognized);
  const charScore = maxLen === 0 ? 100 : Math.round(Math.max(0, 1 - charDist / maxLen) * 100);

  // 4. 音素骨架相似度（识别 drought/drout、flood/flud、blame/blaim 等拼写不同但读音一致的情况）
  const pTarget = toEnglishPhoneticKey(target);
  const pRec = toEnglishPhoneticKey(recognized);
  let phoneticScore = 0;
  if (pTarget && pRec) {
    if (pTarget === pRec) {
      phoneticScore = 96;
    } else {
      const pMax = Math.max(pTarget.length, pRec.length);
      const pDist = levenshteinDistance(pTarget, pRec);
      phoneticScore = Math.round(Math.max(0, 1 - pDist / pMax) * 95);
    }
  }

  return Math.max(charScore, phoneticScore);
}

/**
 * 评测跟读转写文本与目标单词/词组的发音相似度得分 (0..100)
 * 综合支持：缩写口语展开 (sth. -> something)、数字转词 (1,000,000 -> million)、
 * 英美拼写等价、同音异义词免误杀、音素骨架匹配及短句内窗口定位。
 * 得分 >= 75 判定为准确。
 */
export function evaluatePronunciationSimilarity(
  targetText: string,
  recognizedText: string,
  homophones: string[] = []
): PronunciationScoreResult {
  const cleanTarget = sanitizeSpeechString(targetText);
  const cleanRecognized = sanitizeSpeechString(recognizedText);

  if (!cleanRecognized) {
    return { score: 0, isAccurate: false, cleanTarget, cleanRecognized };
  }

  const normalizedRec = normalizeSpokenTokens(cleanRecognized);
  const targetVariants = buildTargetVariants(cleanTarget);
  const recTokens = normalizedRec.split(' ').filter(Boolean);

  let bestScore = 0;

  for (const tVariant of targetVariants) {
    // 整段直接对比
    bestScore = Math.max(bestScore, scoreSinglePair(tVariant, normalizedRec, homophones));

    // 若识别结果带有少量冠词/重复/口语词（如 "a flood"、"the course"、"forecast forecast"、"one million"），
    // 在合理长度内（最多多出 3 个词）做滑动窗口精准匹配
    const tTokens = tVariant.split(' ').filter(Boolean);
    if (recTokens.length > tTokens.length && recTokens.length <= tTokens.length + 3) {
      for (let i = 0; i <= recTokens.length - tTokens.length; i++) {
        const windowStr = recTokens.slice(i, i + tTokens.length).join(' ');
        const winScore = scoreSinglePair(tVariant, windowStr, homophones);
        bestScore = Math.max(bestScore, winScore);
      }
    }
  }

  return {
    score: bestScore,
    isAccurate: bestScore >= 75,
    cleanTarget,
    cleanRecognized,
  };
}
