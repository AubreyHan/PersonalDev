import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  parseMeaningString,
  enrichWord,
  isPlaceholderMeaning,
  isPlaceholderExample,
  deriveInflections,
} from '../api/services/enricher';

function createMockJsonResponse(payload: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 502,
    json: async () => payload,
  } as unknown as Response;
}

function buildYoudaoOfflineFetchMock() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);
    const q = (url.searchParams.get('q') || '').toLowerCase();

    if (url.pathname.includes('/jsonapi')) {
      if (q === 'be related to') {
        return createMockJsonResponse({
          ec: {
            exam_type: ['高中', 'CET4'],
            word: [
              {
                usphone: 'biː rɪˈleɪtɪd tuː',
                ukphone: 'biː rɪˈleɪtɪd tuː',
                trs: [
                  {
                    tr: [{ l: { i: ['与……有关：指两个或多个事物之间存在某种联系或关联。'] } }],
                  },
                ],
              },
            ],
          },
          blng_sents_part: {
            'sentence-pair': [
              {
                sentence: 'The disease is related to poor eating habits.',
                'sentence-translation': '这种疾病与不良的饮食习惯有关。',
              },
            ],
          },
        });
      }

      if (q === 'related') {
        return createMockJsonResponse({
          etym: {
            etyms: {
              zh: [
                {
                  value: '来自 relate（关联、叙述），词根 lat 表示“带来、带回”，原指“带回并建立联系”。',
                },
              ],
            },
          },
          rel_word: {
            rels: [
              {
                rel: {
                  words: [
                    { word: 'relation', tran: '关系；联系' },
                    { word: 'relative', tran: '相对的；亲戚' },
                  ],
                },
              },
            ],
          },
        });
      }

      if (q === 'predict') {
        return createMockJsonResponse({
          ec: {
            exam_type: ['CET4', '考研'],
            word: [
              {
                usphone: 'prɪˈdɪkt',
                ukphone: 'prɪˈdɪkt',
                trs: [
                  {
                    tr: [{ l: { i: ['v. 预言，预测，预报'] } }],
                  },
                ],
              },
            ],
          },
          etym: {
            etyms: {
              zh: [
                {
                  value: 'pre-（预先）+ dict（说）→ 预先说出 → 预言，预测。',
                },
              ],
            },
          },
          rel_word: {
            rels: [
              {
                rel: {
                  words: [
                    { word: 'prediction', tran: '预言；预报' },
                    { word: 'predictable', tran: '可预测的' },
                  ],
                },
              },
            ],
          },
          blng_sents_part: {
            'sentence-pair': [
              {
                sentence: 'Scientists predicted a heavy storm last night.',
                'sentence-translation': '科学家们昨晚预测会有一场大风暴。',
              },
            ],
          },
        });
      }

      if (q === 'a sense of humour') {
        return createMockJsonResponse({
          web_trans: {
            'web-translation': [
              {
                trans: [{ value: '幽默感' }],
              },
            ],
          },
          blng_sents_part: {
            'sentence-pair': [
              {
                sentence: 'He has a great sense of humour.',
                'sentence-translation': '他很有幽默感。',
              },
            ],
          },
        });
      }

      if (q === 'humour') {
        return createMockJsonResponse({
          etym: {
            etyms: {
              zh: [{ value: '源自拉丁语 humor（体液、心境），后引申为“风趣、幽默”。' }],
            },
          },
        });
      }
    }

    if (url.pathname.includes('/suggest')) {
      if (q === 'a sense of humour') {
        return createMockJsonResponse({
          data: {
            entries: [{ entry: 'a sense of humour', explain: '幽默感；风趣感' }],
          },
        });
      }
    }

    return createMockJsonResponse({}, false);
  });
}

describe('enrichWord & phrase translation tests (offline mocked)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', buildYoudaoOfflineFetchMock());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parseMeaningString should correctly parse English words and phrase definitions', () => {
    const r1 = parseMeaningString('n. 情感，情绪；激情', false);
    expect(r1).toEqual({ pos: 'n.', zh: '情感，情绪；激情' });

    const r2 = parseMeaningString('与……有关：指两个或多个事物之间存在某种联系或关联。', true);
    expect(r2).toEqual({ pos: 'phr.', zh: '与……有关' });

    const r3 = parseMeaningString('幽默感', true);
    expect(r3).toEqual({ pos: 'phr.', zh: '幽默感' });

    const r4 = parseMeaningString('v. 放弃，停止：指放弃某事', true);
    expect(r4).toEqual({ pos: 'v.', zh: '放弃，停止' });

    expect(parseMeaningString('（请编辑输入中文释义）', true)).toBeNull();
    expect(parseMeaningString('（暂无中文释义，请手动输入）', true)).toBeNull();
  });

  it('isPlaceholderMeaning and isPlaceholderExample work accurately', () => {
    expect(isPlaceholderMeaning('（请编辑输入中文释义）')).toBe(true);
    expect(isPlaceholderMeaning('（暂无中文释义，请手动输入）')).toBe(true);
    expect(isPlaceholderMeaning('与……有关')).toBe(false);
    expect(isPlaceholderMeaning('emotion definition in English')).toBe(true);

    expect(isPlaceholderExample('这是关于 be related to 的例句。')).toBe(true);
    expect(isPlaceholderExample('请阅读理解该例句')).toBe(true);
    expect(isPlaceholderExample('它被认为与食物消费有关。')).toBe(false);
  });

  it('deriveInflections handles irregular verbs, verb phrases, and non-verb phrases accurately', () => {
    const beInf = deriveInflections('be related to');
    expect(beInf.thirdPerson).toBe('is related to');
    expect(beInf.presentParticiple).toBe('being related to');
    expect(beInf.pastTense).toBe('was related to');
    expect(beInf.pastParticiple).toBe('been related to');

    const runInf = deriveInflections('run out of');
    expect(runInf.thirdPerson).toBe('runs out of');
    expect(runInf.presentParticiple).toBe('running out of');
    expect(runInf.pastTense).toBe('ran out of');
    expect(runInf.pastParticiple).toBe('run out of');

    const giveInf = deriveInflections('give up');
    expect(giveInf.pastTense).toBe('gave up');
    expect(giveInf.pastParticiple).toBe('given up');

    const nounPhraseInf = deriveInflections('a sense of humour');
    expect(nounPhraseInf).toEqual({});
  });

  it('enrichWord enriches phrases like "be related to" with genuine Chinese, core-word etymology, and examples', async () => {
    const res = await enrichWord('be related to');
    expect(res.meanings.length).toBeGreaterThan(0);
    expect(res.meanings.some((m) => m.zh.includes('与') && m.zh.includes('关'))).toBe(true);
    expect(res.meanings.every((m) => !isPlaceholderMeaning(m.zh))).toBe(true);
    expect(res.etymology).toContain('related');
    expect(/[\u4e00-\u9fa5]/.test(res.etymology)).toBe(true);
    expect(res.examples.length).toBeGreaterThan(0);
    expect(res.examples[0].targetInSentence.toLowerCase()).toBe('is related to');
    expect(res.examples.some((ex) => !isPlaceholderExample(ex.zh))).toBe(true);
    expect(res.tags).toEqual(['高中', 'CET4']);
  });

  it('enrichWord enriches words like "predict" with root/etymology explanation and cognates', async () => {
    const res = await enrichWord('predict');
    expect(res.meanings).toEqual([{ pos: 'v.', zh: '预言，预测，预报' }]);
    expect(res.phoneticUs).toBe('/prɪˈdɪkt/');
    expect(res.etymology).toContain('pre-');
    expect(res.etymology).toContain('prediction');
    expect(res.examples[0].targetInSentence).toBe('predicted');
  });

  it('enrichWord enriches phrases like "a sense of humour" via web_trans/suggest', async () => {
    const res = await enrichWord('a sense of humour');
    expect(res.meanings.length).toBeGreaterThan(0);
    expect(res.meanings.some((m) => m.zh.includes('幽默感'))).toBe(true);
    expect(res.examples.length).toBeGreaterThan(0);
    expect(res.examples.some((ex) => !isPlaceholderExample(ex.zh))).toBe(true);
    expect(res.etymology).toContain('humour');
  });

  it('enrichWord uses Workers AI refinement when AI binding is provided', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline network error');
    }));

    const mockAi = {
      run: vi.fn(async () => ({
        response: JSON.stringify({
          syllables: 'in·for·ma·tion',
          phoneticUs: '/ˌɪnfərˈmeɪʃn/',
          meanings: [{ pos: 'n.', zh: '信息；资料；情报' }],
          etymology: 'in-（进入）+ form（形成）+ -ation（名词后缀）→ 形成于头脑中的内容 → 信息。',
          inflections: {},
          homophones: [],
          examples: [
            {
              en: 'We need more information before making a decision.',
              zh: '在做决定前我们需要更多信息。',
              targetInSentence: 'information',
            },
          ],
        }),
      })),
    };

    const res = await enrichWord('information', mockAi);
    expect(mockAi.run).toHaveBeenCalledTimes(1);
    expect(res.syllables).toBe('in·for·ma·tion');
    expect(res.meanings).toEqual([{ pos: 'n.', zh: '信息；资料；情报' }]);
    expect(res.etymology).toContain('form');
    expect(res.examples[0].zh).toBe('在做决定前我们需要更多信息。');
  });

  it('enrichWord gracefully falls back to deterministic local morphology and inflections when completely offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network unreachable');
    }));

    const res = await enrichWord('predict');
    expect(res.normalizedText).toBe('predict');
    expect(res.inflections.pastTense).toBe('predicted');
    expect(res.etymology).toContain('pre-');
    expect(res.etymology).toContain('dict/dic');
    expect(res.meanings.length).toBe(1);
    expect(res.examples.length).toBe(1);
  });
});
