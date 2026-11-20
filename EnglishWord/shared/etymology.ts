import { normalizeText } from './inflections';

const PHRASE_FUNCTION_WORDS = new Set([
  'be', 'am', 'is', 'are', 'was', 'were', 'been', 'being',
  'do', 'does', 'did', 'done',
  'have', 'has', 'had',
  'get', 'got', 'take', 'took', 'make', 'made',
  'a', 'an', 'the',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'as', 'into',
  'up', 'out', 'off', 'down', 'over', 'about',
  'it', 'one', 'ones', 'oneself', 'not', 'no', 'so', 'than',
]);

interface AffixRule {
  forms: string[];
  label: string;
  meaning: string;
}

const PREFIX_RULES: AffixRule[] = [
  { forms: ['inter'], label: 'inter-', meaning: '在……之间、相互' },
  { forms: ['trans'], label: 'trans-', meaning: '跨越、转换、转移' },
  { forms: ['super'], label: 'super-', meaning: '超级、在……之上' },
  { forms: ['micro'], label: 'micro-', meaning: '微、微小' },
  { forms: ['multi'], label: 'multi-', meaning: '多、多种' },
  { forms: ['under'], label: 'under-', meaning: '在……下、不足' },
  { forms: ['anti'], label: 'anti-', meaning: '反对、抗、防' },
  { forms: ['auto'], label: 'auto-', meaning: '自己、自动' },
  { forms: ['over'], label: 'over-', meaning: '过度、在……上方' },
  { forms: ['fore'], label: 'fore-', meaning: '在前面、预先' },
  { forms: ['tele'], label: 'tele-', meaning: '远距离、电信' },
  { forms: ['pre'], label: 'pre-', meaning: '预先、在……之前' },
  { forms: ['pro'], label: 'pro-', meaning: '向前、支持' },
  { forms: ['dis'], label: 'dis-', meaning: '否定、分离、去除' },
  { forms: ['mis'], label: 'mis-', meaning: '错误、不良' },
  { forms: ['sub'], label: 'sub-', meaning: '在下面、次级' },
  { forms: ['com', 'con', 'col', 'co'], label: 'co-/com-/con-/col-', meaning: '共同、全部、加强' },
  { forms: ['out'], label: 'out-', meaning: '向外、超过' },
  { forms: ['un'], label: 'un-', meaning: '不、否定、相反动作' },
  { forms: ['in', 'im', 'il', 'ir'], label: 'in-/im-/il-/ir-', meaning: '向内；或表示否定“不、无”' },
  { forms: ['re'], label: 're-', meaning: '回、重新、再次、相互' },
  { forms: ['ex'], label: 'ex-', meaning: '向外、超出' },
  { forms: ['de'], label: 'de-', meaning: '向下、去除、使减弱' },
  { forms: ['en', 'em'], label: 'en-/em-', meaning: '使成为、置于……之中' },
  { forms: ['bi'], label: 'bi-', meaning: '二、双' },
];

const ROOT_RULES: AffixRule[] = [
  { forms: ['struct'], label: 'struct', meaning: '建造、构建' },
  { forms: ['scrib', 'script'], label: 'scrib/script', meaning: '写、记录' },
  { forms: ['spect', 'spic', 'spec'], label: 'spect/spic/spec', meaning: '看、观察' },
  { forms: ['chron'], label: 'chron', meaning: '时间' },
  { forms: ['graph', 'gram'], label: 'graph/gram', meaning: '写、画、文字' },
  { forms: ['gress', 'grad'], label: 'grad/gress', meaning: '步、行、前进' },
  { forms: ['press'], label: 'press', meaning: '压、按' },
  { forms: ['tract'], label: 'tract', meaning: '拉、拖、引' },
  { forms: ['simil'], label: 'simil', meaning: '相似、相同' },
  { forms: ['popul'], label: 'popul', meaning: '人民、大众' },
  { forms: ['dict', 'dic'], label: 'dict/dic', meaning: '说、言、宣告' },
  { forms: ['port'], label: 'port', meaning: '搬运、港口' },
  { forms: ['form'], label: 'form', meaning: '形式、形成、塑造' },
  { forms: ['duct', 'duc'], label: 'duc/duct', meaning: '引导、带来' },
  { forms: ['miss', 'mit'], label: 'mit/miss', meaning: '送、投、派' },
  { forms: ['pend', 'pens'], label: 'pend/pens', meaning: '悬挂、称重、花费' },
  { forms: ['tain', 'ten', 'tin'], label: 'tain/ten/tin', meaning: '握、持、保持' },
  { forms: ['vers', 'vert'], label: 'vers/vert', meaning: '转、转变' },
  { forms: ['logue', 'log'], label: 'log/logue', meaning: '说话、研究、逻辑' },
  { forms: ['phon'], label: 'phon', meaning: '声音、发音' },
  { forms: ['path'], label: 'path', meaning: '感受、苦痛、通道' },
  { forms: ['sens', 'sent'], label: 'sens/sent', meaning: '感觉、思想' },
  { forms: ['cogn'], label: 'cogn', meaning: '知道、认识' },
  { forms: ['puls', 'pel'], label: 'pel/puls', meaning: '推、驱动' },
  { forms: ['rupt'], label: 'rupt', meaning: '破、断' },
  { forms: ['sign'], label: 'sign', meaning: '记号、标志' },
  { forms: ['serv'], label: 'serv', meaning: '服务、保留、观察' },
  { forms: ['stat', 'sist', 'sta'], label: 'sist/sta/stat', meaning: '站立、放置、持久' },
  { forms: ['spir'], label: 'spir', meaning: '呼吸、精神' },
  { forms: ['tend', 'tens', 'tent'], label: 'tend/tens/tent', meaning: '伸、趋向' },
  { forms: ['vent', 'ven'], label: 'ven/vent', meaning: '来、到达' },
  { forms: ['ceed', 'cess', 'ced'], label: 'ced/ceed/cess', meaning: '走、退、前进' },
  { forms: ['clud', 'clus'], label: 'clud/clus', meaning: '关闭' },
  { forms: ['corp'], label: 'corp', meaning: '身体、团体' },
  { forms: ['cred'], label: 'cred', meaning: '相信、信任' },
  { forms: ['fact', 'fect', 'fac'], label: 'fac/fact/fect', meaning: '做、制作' },
  { forms: ['lect', 'leg'], label: 'lect/leg', meaning: '选择、收集、读' },
  { forms: ['ceiv', 'cept', 'cap'], label: 'ceiv/cept/cap', meaning: '拿、抓、取得' },
  { forms: ['soci'], label: 'soci', meaning: '同伴、联合、社会' },
  { forms: ['solv', 'solut'], label: 'solv/solut', meaning: '松开、解决' },
  { forms: ['temp'], label: 'temp', meaning: '时间、调节' },
  { forms: ['term'], label: 'term', meaning: '界限、术语、期' },
  { forms: ['test'], label: 'test', meaning: '测试、证明' },
  { forms: ['tort'], label: 'tort', meaning: '扭曲、弯曲' },
  { forms: ['medi'], label: 'medi', meaning: '中间、媒介' },
  { forms: ['norm'], label: 'norm', meaning: '标准、规范' },
  { forms: ['part'], label: 'part', meaning: '部分、分开' },
  { forms: ['prim'], label: 'prim', meaning: '第一、首要' },
  { forms: ['rect'], label: 'rect', meaning: '直、正、指导' },
  { forms: ['sequ', 'sec'], label: 'sec/sequ', meaning: '跟随' },
  { forms: ['volv', 'volut'], label: 'volv/volut', meaning: '卷、转' },
  { forms: ['vid', 'vis'], label: 'vis/vid', meaning: '看、可见' },
  { forms: ['pos', 'pon'], label: 'pos/pon', meaning: '放、放置' },
  { forms: ['ject'], label: 'ject', meaning: '投、掷、扔' },
  { forms: ['voc', 'vok'], label: 'voc/vok', meaning: '声音、喊叫' },
  { forms: ['mob', 'mot', 'mov'], label: 'mob/mot/mov', meaning: '移动、动' },
  { forms: ['lat'], label: 'lat', meaning: '带、带来、放' },
  { forms: ['fer'], label: 'fer', meaning: '带、拿、产生' },
  { forms: ['mem'], label: 'mem', meaning: '记忆' },
  { forms: ['val'], label: 'val', meaning: '价值、强壮' },
  { forms: ['aud'], label: 'aud', meaning: '听' },
  { forms: ['bio'], label: 'bio', meaning: '生命、生物' },
  { forms: ['cur'], label: 'cur', meaning: '跑、发生、关心' },
  { forms: ['fin'], label: 'fin', meaning: '界限、结束' },
  { forms: ['flu'], label: 'flu', meaning: '流、流动' },
  { forms: ['gen'], label: 'gen', meaning: '产生、起源、种类' },
  { forms: ['loc'], label: 'loc', meaning: '地方、位置' },
  { forms: ['man'], label: 'man', meaning: '手、人工' },
  { forms: ['min'], label: 'min', meaning: '小、少、突出' },
  { forms: ['nat'], label: 'nat', meaning: '出生、本质' },
  { forms: ['nov'], label: 'nov', meaning: '新' },
  { forms: ['ord'], label: 'ord', meaning: '顺序、命令' },
  { forms: ['ped'], label: 'ped', meaning: '脚、走' },
  { forms: ['plic', 'pli'], label: 'pli/plic', meaning: '折叠、倍' },
  { forms: ['sci'], label: 'sci', meaning: '知道、知识' },
  { forms: ['urb'], label: 'urb', meaning: '城市' },
  { forms: ['vac'], label: 'vac', meaning: '空、空闲' },
  { forms: ['viv', 'vit'], label: 'viv/vit', meaning: '活、生命' },
  { forms: ['act', 'ag'], label: 'act/ag', meaning: '做、行动' },
];

const SUFFIX_RULES: AffixRule[] = [
  { forms: ['ation', 'ition', 'tion', 'sion'], label: '-ation/-tion/-sion', meaning: '名词后缀，表动作、状态或结果' },
  { forms: ['ative', 'ive'], label: '-ive/-ative', meaning: '形容词/名词后缀，表“有……倾向的”' },
  { forms: ['wards', 'ward'], label: '-ward/-wards', meaning: '副词/形容词后缀，表“向……方向”' },
  { forms: ['able', 'ible'], label: '-able/-ible', meaning: '形容词后缀，表“可……的、能……的”' },
  { forms: ['ment'], label: '-ment', meaning: '名词后缀，表行为、过程或产物' },
  { forms: ['ness'], label: '-ness', meaning: '名词后缀，表性质或状态' },
  { forms: ['ship'], label: '-ship', meaning: '名词后缀，表关系、身份或技能' },
  { forms: ['hood'], label: '-hood', meaning: '名词后缀，表时期、状态或群体' },
  { forms: ['less'], label: '-less', meaning: '形容词后缀，表“无、没有”' },
  { forms: ['ious', 'ous'], label: '-ous/-ious', meaning: '形容词后缀，表“充满……的、具有……性质的”' },
  { forms: ['ial', 'al'], label: '-al/-ial', meaning: '形容词/名词后缀，表“……的；或过程/行为”' },
  { forms: ['ity', 'ty'], label: '-ity/-ty', meaning: '名词后缀，表抽象性质或状态' },
  { forms: ['ful'], label: '-ful', meaning: '形容词后缀，表“充满……的”' },
  { forms: ['ize', 'ise'], label: '-ize/-ise', meaning: '动词后缀，表“使……化、实行”' },
  { forms: ['ist'], label: '-ist', meaning: '名词后缀，表“……家、主义者”' },
  { forms: ['ism'], label: '-ism', meaning: '名词后缀，表“主义、学说、现象”' },
  { forms: ['dom'], label: '-dom', meaning: '名词后缀，表“领域、地位、状态”' },
  { forms: ['ing'], label: '-ing', meaning: '现在分词/动名词后缀，表正在进行或事物' },
  { forms: ['er', 'or'], label: '-er/-or', meaning: '名词后缀，表“做……的人或物”' },
  { forms: ['en'], label: '-en', meaning: '动词/形容词后缀，表“使成为；由……制成的”' },
  { forms: ['ed'], label: '-ed', meaning: '过去式/过去分词或形容词后缀，表“已……的、被……的”' },
  { forms: ['ly'], label: '-ly', meaning: '副词或形容词后缀，表方式或“具有……特征的”' },
];

/**
 * 从英语词组中提取最核心的实词用于查询词源与构词解析
 */
export function extractCoreWordFromPhrase(phrase: string): string | null {
  const words = normalizeText(phrase)
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z-]/g, ''))
    .filter(Boolean);

  if (words.length === 0) return null;

  const contentWords = words.filter((w) => !PHRASE_FUNCTION_WORDS.has(w) && w.length >= 3);
  const pool = contentWords.length > 0 ? contentWords : words;

  let best = pool[0];
  for (const w of pool) {
    if (w.length > best.length) {
      best = w;
    }
  }
  return best || null;
}

function stripHtmlAndWhitespace(raw: string): string {
  return raw.replace(/<[^>]+>/g, '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();
}

/**
 * 格式化有道词典词源与同根词为简洁清晰的中文学习说明
 */
export function formatYoudaoEtymology(
  rawValue?: string,
  rels?: any[],
  coreWordLabel?: string
): string {
  const parts: string[] = [];

  if (rawValue && typeof rawValue === 'string') {
    const cleaned = stripHtmlAndWhitespace(rawValue).replace(/\n+/g, ' ').trim();
    if (/[\u4e00-\u9fa5]/.test(cleaned)) {
      const sentences = cleaned.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean);
      let summary = '';
      for (const s of sentences) {
        if (!summary) {
          summary = s.length > 220 ? `${s.slice(0, 217)}...` : s;
        } else if (summary.length + s.length <= 220) {
          summary += s;
        } else {
          break;
        }
        if (sentences.indexOf(s) >= 1) break;
      }
      if (summary) {
        parts.push(coreWordLabel ? `【短语核心词 ${coreWordLabel}】${summary}` : summary);
      }
    }
  }

  if (Array.isArray(rels) && rels.length > 0) {
    const cognateList: string[] = [];
    for (const group of rels) {
      const relWords = group?.rel?.words;
      if (!Array.isArray(relWords)) continue;
      for (const rw of relWords) {
        if (typeof rw?.word === 'string' && typeof rw?.tran === 'string') {
          const word = rw.word.trim();
          const tran = rw.tran.trim().replace(/[；;]+$/, '');
          if (word && /[\u4e00-\u9fa5]/.test(tran)) {
            const briefTran = tran.split(/[；;，,]/)[0].trim();
            cognateList.push(`${word}（${briefTran}）`);
          }
        }
        if (cognateList.length >= 3) break;
      }
      if (cognateList.length >= 3) break;
    }
    if (cognateList.length > 0) {
      parts.push(`同根拓展：${cognateList.join('、')}`);
    }
  }

  return parts.join('\n').trim();
}

function analyzeSingleWordParts(word: string): {
  matchedParts: string[];
  prefix?: string;
  root?: string;
  suffix?: string;
} {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return { matchedParts: [] };

  let remaining = clean;
  let prefixRule: AffixRule | undefined;
  let matchedPrefixForm = '';
  let suffixRule: AffixRule | undefined;
  let matchedSuffixForm = '';

  // 1. 识别前缀（至少保留 3 个字符给词根）
  for (const rule of PREFIX_RULES) {
    for (const form of rule.forms) {
      if (remaining.startsWith(form) && remaining.length - form.length >= 3) {
        prefixRule = rule;
        matchedPrefixForm = form;
        remaining = remaining.slice(form.length);
        break;
      }
    }
    if (prefixRule) break;
  }

  // 2. 识别后缀（至少保留 2 个字符给词干/词根）
  for (const rule of SUFFIX_RULES) {
    for (const form of rule.forms) {
      if (remaining.endsWith(form) && remaining.length - form.length >= 2) {
        suffixRule = rule;
        matchedSuffixForm = form;
        remaining = remaining.slice(0, -form.length);
        break;
      }
    }
    if (suffixRule) break;
  }

  // 3. 在剩余词干（或全词）中查找常见词根
  let rootRule: AffixRule | undefined;
  for (const rule of ROOT_RULES) {
    if (
      rule.forms.some(
        (form) =>
          remaining.includes(form) ||
          (remaining.length >= 3 && clean.includes(form) && matchedPrefixForm !== form)
      )
    ) {
      rootRule = rule;
      break;
    }
  }

  const matchedParts: string[] = [];
  if (prefixRule) {
    matchedParts.push(`${matchedPrefixForm}-（前缀：${prefixRule.meaning}）`);
  }
  if (rootRule) {
    matchedParts.push(`${rootRule.label}（词根：${rootRule.meaning}）`);
  }
  if (suffixRule) {
    matchedParts.push(`-${matchedSuffixForm}（${suffixRule.meaning}）`);
  }

  return {
    matchedParts,
    prefix: prefixRule ? `${matchedPrefixForm}-` : undefined,
    root: rootRule?.label,
    suffix: suffixRule ? `-${matchedSuffixForm}` : undefined,
  };
}

/**
 * 确定性词根词缀与构词拆解器（作为云端词源与 AI 均不可用时的本地兜底）
 */
export function analyzeWordMorphology(rawText: string): string {
  const norm = normalizeText(rawText);
  if (!norm) {
    return '基础词条：请结合音节、词义与例句语境记忆。';
  }

  if (norm.includes(' ')) {
    const tokens = norm.split(/\s+/).filter(Boolean);
    const coreWord = extractCoreWordFromPhrase(norm);
    const joinedFormula = tokens.join(' + ');

    if (coreWord) {
      const coreAnalysis = analyzeSingleWordParts(coreWord);
      if (coreAnalysis.matchedParts.length > 0) {
        return `短语构词拆解：由 "${joinedFormula}" 组成；核心词 ${coreWord} → ${coreAnalysis.matchedParts.join(' + ')}。`;
      }
      return `短语结构解析：由 "${joinedFormula}" 构成固定搭配，建议以核心词 "${coreWord}" 为中心结合介词/副词搭配记忆。`;
    }

    return `短语结构解析：由 "${joinedFormula}" 构成的固定表达，建议整体把握语境与搭配用法。`;
  }

  const single = analyzeSingleWordParts(norm);
  if (single.matchedParts.length > 0) {
    return `构词拆解：${single.matchedParts.join(' + ')} → 可按词根词缀逻辑辅助理解词义与拼写。`;
  }

  return '基础核心词根词：建议结合音节拼读与语境例句整体记忆，并留意其常见词形变化与派生用法。';
}
