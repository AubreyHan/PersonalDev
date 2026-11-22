import { describe, it, expect } from 'vitest';
import {
  mergeWordInflections,
  filterInflectionsByPos,
  extractPosFlags,
  tokenizeIntoSlots,
  groupTokensByWord,
  normalizeText,
  splitSentenceForCloze,
  highlightTargetSegments,
} from '../inflections';
import {
  isWordDueForReview,
  calculateNextReviewState,
  initializeFirstStudyState,
  applyReviewPenaltyState,
  completeRequeuedReviewState,
  completeSpotCheckPassState,
  createReviewStageProgress,
  recordReviewStageSuccess,
  recordReviewStageError,
} from '../ebbinghaus';
import {
  isHomophoneMatch,
  isHomophonePrefix,
  levenshteinDistance,
  evaluatePronunciationSimilarity,
  extractEnglishSpeechText,
} from '../phonetics';
import {
  extractCoreWordFromPhrase,
  formatYoudaoEtymology,
  analyzeWordMorphology,
} from '../etymology';
import { parseBulkWordInput } from '../bulkImport';

describe('shared/inflections', () => {
  it('should normalize texts properly including multi-space phrases', () => {
    expect(normalizeText('  Hello World! ')).toBe('hello world!');
    expect(normalizeText('  be   related   to  ')).toBe('be related to');
  });

  it('should merge identical inflections and filter base-identical ones', () => {
    const playedMerged = mergeWordInflections('play', {
      thirdPerson: 'plays',
      presentParticiple: 'playing',
      pastTense: 'played',
      pastParticiple: 'played',
    });

    expect(playedMerged).toEqual([
      { labels: ['第三人称单数'], form: 'plays' },
      { labels: ['现在分词'], form: 'playing' },
      { labels: ['过去式', '过去分词'], form: 'played' },
    ]);

    const cutMerged = mergeWordInflections('cut', {
      thirdPerson: 'cuts',
      presentParticiple: 'cutting',
      pastTense: 'cut',
      pastParticiple: 'cut',
    });

    expect(cutMerged).toEqual([
      { labels: ['第三人称单数'], form: 'cuts' },
      { labels: ['现在分词'], form: 'cutting' },
    ]);
  });

  it('should strictly filter inflections by part of speech (and never misclassify adv. as v.)', () => {
    const advFlags = extractPosFlags([{ pos: 'adv.', zh: '迅速地' }]);
    expect(advFlags.hasAdv).toBe(true);
    expect(advFlags.hasVerb).toBe(false);

    // Noun should keep only plural and strip bogus verb/adj forms
    const nounFiltered = filterInflectionsByPos(
      'apple',
      {
        plural: 'apples',
        thirdPerson: 'apples',
        presentParticiple: 'appling',
        pastTense: 'appled',
        pastParticiple: 'appled',
        comparative: 'appler',
      },
      [{ pos: 'n.', zh: '苹果' }]
    );
    expect(nounFiltered).toEqual({ plural: 'apples' });

    // Adjective should keep only comparative/superlative and strip verb/plural forms
    const adjMerged = mergeWordInflections(
      'happy',
      {
        plural: 'happies',
        presentParticiple: 'happying',
        pastTense: 'happied',
        comparative: 'happier',
        superlative: 'happiest',
      },
      [{ pos: 'adj.', zh: '快乐的' }]
    );
    expect(adjMerged).toEqual([
      { labels: ['比较级'], form: 'happier' },
      { labels: ['最高级'], form: 'happiest' },
    ]);

    // Preposition/conjunction should have no inflections
    expect(
      filterInflectionsByPos(
        'because',
        { plural: 'becauses', pastTense: 'becaused', presentParticiple: 'becausing' },
        [{ pos: 'conj.', zh: '因为' }]
      )
    ).toEqual({});

    // Verb-only word should strip plural and comparative
    expect(
      filterInflectionsByPos(
        'predict',
        { plural: 'predicts', thirdPerson: 'predicts', pastTense: 'predicted', comparative: 'more predict' },
        [{ pos: 'vt.', zh: '预测' }]
      )
    ).toEqual({ thirdPerson: 'predicts', pastTense: 'predicted' });

    // Non-verb phrase should strip all inflections
    expect(
      filterInflectionsByPos(
        'high school',
        { pastTense: 'highed school', presentParticiple: 'highing school' },
        [{ pos: 'phr.', zh: '高中' }]
      )
    ).toEqual({});
  });

  it('should tokenize word and phrases into slots', () => {
    const singleWord = tokenizeIntoSlots('book');
    expect(singleWord).toHaveLength(4);
    expect(singleWord.every((t) => t.isSlot)).toBe(true);

    const phrase = tokenizeIntoSlots('look at');
    expect(phrase[4]).toEqual({ index: 4, char: ' ', isSlot: false });
    expect(phrase[0].isSlot).toBe(true);
    expect(phrase[5].isSlot).toBe(true);
  });

  it('should group slot tokens by word boundaries and keep original token indices', () => {
    const infoTokens = tokenizeIntoSlots('information');
    const infoGroups = groupTokensByWord(infoTokens);
    expect(infoGroups).toHaveLength(1);
    expect(infoGroups[0]).toHaveLength(11);
    expect(infoGroups[0][0].index).toBe(0);
    expect(infoGroups[0][10].index).toBe(10);

    const phraseTokens = tokenizeIntoSlots('be related to');
    const phraseGroups = groupTokensByWord(phraseTokens);
    expect(phraseGroups).toHaveLength(3);
    expect(phraseGroups.map((g) => g.length)).toEqual([2, 7, 2]);
    expect(phraseGroups[0].map((t) => t.index)).toEqual([0, 1]);
    expect(phraseGroups[1].map((t) => t.index)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    expect(phraseGroups[2].map((t) => t.index)).toEqual([11, 12]);

    const hyphenTokens = tokenizeIntoSlots('well-known');
    const hyphenGroups = groupTokensByWord(hyphenTokens);
    expect(hyphenGroups).toHaveLength(1);
    expect(hyphenGroups[0]).toHaveLength(10);
    expect(hyphenGroups[0][4]).toEqual({ index: 4, char: '-', isSlot: false });
  });

  it('should safely split cloze sentences with special regex chars and mask duplicate target answers', () => {
    const res = splitSentenceForCloze(
      'Her fear of heights grew, and that fear haunted her (fear).',
      'fear',
      'fear'
    );
    expect(res.found).toBe(true);
    expect(res.before).toBe('Her ');
    expect(res.matchedTarget).toBe('fear');
    expect(res.after).toBe(' of heights grew, and that ____ haunted her (____).');

    // Special regex characters must not crash
    const regexSafe = splitSentenceForCloze(
      'I look forward to [c++?] meeting you.',
      '[c++?]',
      '[c++?]'
    );
    expect(regexSafe.found).toBe(true);
    expect(regexSafe.matchedTarget).toBe('[c++?]');

    const segments = highlightTargetSegments('It is related to (a+b) and relates to us.', 'related to');
    expect(segments.some((s) => s.highlight && s.text === 'related to')).toBe(true);
  });
});

describe('shared/ebbinghaus', () => {
  it('should correctly determine due words including overdue natural rollover', () => {
    const today = '2026-11-05';

    expect(isWordDueForReview({ status: 'reviewing', nextReviewDate: '2026-11-05' }, today)).toBe(true);
    expect(isWordDueForReview({ status: 'reviewing', nextReviewDate: '2026-11-03' }, today)).toBe(true);
    expect(isWordDueForReview({ status: 'reviewing', nextReviewDate: '2026-11-06' }, today)).toBe(false);
    expect(isWordDueForReview({ status: 'unlearned', nextReviewDate: '2026-11-05' }, today)).toBe(false);
    expect(isWordDueForReview({ status: 'mastered', nextReviewDate: '2026-11-05' }, today)).toBe(false);
  });

  it('should initialize first study state properly', () => {
    const init = initializeFirstStudyState('2026-11-05');
    expect(init.status).toBe('reviewing');
    expect(init.ebbinghausStage).toBe(1);
    expect(init.nextReviewDate).toBe('2026-11-06');
  });

  it('should advance stage on success and reset on error', () => {
    const current = {
      status: 'reviewing' as const,
      ebbinghausStage: 1,
      totalReviewCount: 1,
      errorCount: 0,
      stageResetCount: 0,
    };

    const passResult = calculateNextReviewState(current, true, null, '2026-11-05');
    expect(passResult.status).toBe('reviewing');
    expect(passResult.ebbinghausStage).toBe(2);
    expect(passResult.nextReviewDate).toBe('2026-11-07');
    expect(passResult.totalReviewCount).toBe(2);
    expect(passResult.errorCount).toBe(0);

    const failResult = calculateNextReviewState(current, false, '2.1', '2026-11-05');
    expect(failResult.status).toBe('reviewing');
    expect(failResult.ebbinghausStage).toBe(1);
    expect(failResult.nextReviewDate).toBe('2026-11-06');
    expect(failResult.errorCount).toBe(1);
    expect(failResult.stageResetCount).toBe(1);
    expect(failResult.lastErrorStep).toBe('2.1');

    const stage6 = { ...current, ebbinghausStage: 6 };
    const masterResult = calculateNextReviewState(stage6, true, null, '2026-11-05');
    expect(masterResult.status).toBe('mastered');
    expect(masterResult.ebbinghausStage).toBe(6);
    expect(masterResult.nextReviewDate).toBeNull();
  });

  it('should handle intra-day penalty & re-queue transitions accurately', () => {
    const penalty = applyReviewPenaltyState({ errorCount: 1, stageResetCount: 1 }, '2.1', '2026-11-05');
    expect(penalty.status).toBe('reviewing');
    expect(penalty.ebbinghausStage).toBe(1);
    expect(penalty.nextReviewDate).toBe('2026-11-05'); // 保持在今天，直到队尾回炉过关
    expect(penalty.errorCount).toBe(2);
    expect(penalty.stageResetCount).toBe(2);

    const requeueDone = completeRequeuedReviewState(
      { totalReviewCount: 3, errorCount: 2, stageResetCount: 2, lastErrorStep: '2.1' },
      '2026-11-05'
    );
    expect(requeueDone.ebbinghausStage).toBe(1); // 回炉完成不升 Stage 2，而是停留 Stage 1 次日复习
    expect(requeueDone.nextReviewDate).toBe('2026-11-06');
    expect(requeueDone.totalReviewCount).toBe(4);

    const spotOk = completeSpotCheckPassState(
      { totalReviewCount: 5, errorCount: 0, stageResetCount: 0 },
      '2026-11-05'
    );
    expect(spotOk.status).toBe('mastered');
    expect(spotOk.nextReviewDate).toBeNull();
    expect(spotOk.totalReviewCount).toBe(6);
  });

  it('should pass review stage on first try, and require 2 consecutive correct answers after any error', () => {
    // 1. 首次答对即可通过
    const fresh = createReviewStageProgress(false);
    expect(fresh).toEqual({ consecutiveCorrect: 0, requiredConsecutive: 1 });
    const firstTryPass = recordReviewStageSuccess(fresh);
    expect(firstTryPass.passed).toBe(true);
    expect(firstTryPass.next).toEqual({ consecutiveCorrect: 1, requiredConsecutive: 1 });

    // 2. 首次出错后，升级为连续对 2 次
    const afterFirstErr = recordReviewStageError(fresh);
    expect(afterFirstErr).toEqual({ consecutiveCorrect: 0, requiredConsecutive: 2 });

    // 答对第 1 次：未通过，连对 = 1
    const firstOkAfterErr = recordReviewStageSuccess(afterFirstErr);
    expect(firstOkAfterErr.passed).toBe(false);
    expect(firstOkAfterErr.next).toEqual({ consecutiveCorrect: 1, requiredConsecutive: 2 });

    // 若第 2 次又出错：连对清零，仍需连续对 2 次
    const streakBroken = recordReviewStageError(firstOkAfterErr.next);
    expect(streakBroken).toEqual({ consecutiveCorrect: 0, requiredConsecutive: 2 });

    // 重新连续答对 2 次方可通关
    const retry1 = recordReviewStageSuccess(streakBroken);
    expect(retry1.passed).toBe(false);
    const retry2 = recordReviewStageSuccess(retry1.next);
    expect(retry2.passed).toBe(true);
    expect(retry2.next).toEqual({ consecutiveCorrect: 2, requiredConsecutive: 2 });

    // 3. 关闭错题重温卡后恢复阶段：直接以 requiredConsecutive = 2 初始化
    const resumedAfterErr = createReviewStageProgress(true);
    expect(resumedAfterErr).toEqual({ consecutiveCorrect: 0, requiredConsecutive: 2 });
  });
});

describe('shared/phonetics', () => {
  it('should detect homophones and homophone prefixes without false positives on target', () => {
    const homophones = ['right', 'rite', 'here'];
    expect(isHomophoneMatch('right', 'write', homophones)).toBe(true);
    expect(isHomophoneMatch('rite', 'write', homophones)).toBe(true);
    expect(isHomophoneMatch('write', 'write', homophones)).toBe(false);
    expect(isHomophoneMatch('wrong', 'write', homophones)).toBe(false);

    expect(isHomophonePrefix('ri', 'write', homophones)).toBe(true);
    expect(isHomophonePrefix('her', 'hear', homophones)).toBe(true);
    expect(isHomophonePrefix('wr', 'write', homophones)).toBe(false);
  });

  it('should calculate Levenshtein distance', () => {
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
    expect(levenshteinDistance('book', 'book')).toBe(0);
  });

  it('should evaluate pronunciation score and accuracy threshold (>= 75)', () => {
    const perfect = evaluatePronunciationSimilarity('information', 'information');
    expect(perfect.score).toBe(100);
    expect(perfect.isAccurate).toBe(true);

    const close = evaluatePronunciationSimilarity('information', 'informatio');
    expect(close.score).toBeGreaterThanOrEqual(90);
    expect(close.isAccurate).toBe(true);

    const bad = evaluatePronunciationSimilarity('information', 'apple');
    expect(bad.score).toBeLessThan(40);
    expect(bad.isAccurate).toBe(false);

    const hyphenAndPhrase = evaluatePronunciationSimilarity('well-known', 'well known');
    expect(hyphenAndPhrase.score).toBe(100);
    expect(hyphenAndPhrase.isAccurate).toBe(true);

    // 强制提取英文并过滤非英文干扰
    expect(extractEnglishSpeechText('谢谢 hello 哈喽')).toBe('hello');
    expect(extractEnglishSpeechText('谢谢观看！')).toBe('');
    expect(extractEnglishSpeechText('be related to。')).toBe('be related to');

    // 口语缩写、数字转词、同音词、音素等价与短句窗口防误杀
    expect(evaluatePronunciationSimilarity('be likely to do sth.', 'be likely to do something').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('million', '1,000,000').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('million', 'one million').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('course', 'coarse').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('drought', 'drout').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('flood', 'a flood').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('heat wave', 'heatwave').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('humour', 'humor').isAccurate).toBe(true);
    expect(evaluatePronunciationSimilarity('blame', 'apple').isAccurate).toBe(false);
  });
});

describe('shared/etymology', () => {
  it('should extract primary lexical core word from phrases', () => {
    expect(extractCoreWordFromPhrase('be related to')).toBe('related');
    expect(extractCoreWordFromPhrase('a sense of humour')).toBe('humour');
    expect(extractCoreWordFromPhrase('look forward to')).toBe('forward');
  });

  it('should format Youdao etymology and cognate words cleanly', () => {
    const formatted = formatYoudaoEtymology(
      '这个单词由前缀pre-和词根dicere构成。第二句补充。第三句应忽略。',
      [{ rel: { pos: 'n.', words: [{ word: 'prediction', tran: ' 预言；预测' }] } }],
      undefined
    );
    expect(formatted).toContain('前缀pre-');
    expect(formatted).toContain('同根拓展：prediction（预言）');

    const phraseFormatted = formatYoudaoEtymology('词源说明。', [], 'related');
    expect(phraseFormatted).toContain('【短语核心词 related】词源说明。');
  });

  it('should analyze prefixes, roots, suffixes and phrase breakdown deterministically', () => {
    const predict = analyzeWordMorphology('predict');
    expect(predict).toContain('pre-');
    expect(predict).toContain('dict');

    const intl = analyzeWordMorphology('international');
    expect(intl).toContain('inter-');
    expect(intl).toContain('-al');

    const phrase = analyzeWordMorphology('be related to');
    expect(phrase).toContain('be + related + to');
    expect(phrase).toContain('related');
  });
});

describe('shared/bulkImport', () => {
  it('parses multi-line plain English words and phrases accurately', () => {
    const pasted = `
forecast
prepare
flood
float
million
dry
drought
heat wave
finance
financial
blame
be likely to do sth.
average
profession
professional
engineer
course
    `;
    const res = parseBulkWordInput(pasted);
    expect(res.validItems).toHaveLength(17);
    expect(res.invalidItems).toHaveLength(0);
    expect(res.duplicateItems).toHaveLength(0);
    expect(res.validItems[7].text).toBe('heat wave');
    expect(res.validItems[11].text).toBe('be likely to do sth.');
  });

  it('parses multi-line vocabulary sheets with POS and Chinese meanings, deduplicates, and flags invalid lines', () => {
    const pasted = `
1. forecast v. 预测
2. prepare v. 准备
flood n. 洪水 v. 淹没
heat wave 热浪
be likely to do sth. 有可能做某事
Forecast v. 预测
纯中文无效行
12345
    `;
    const res = parseBulkWordInput(pasted);
    expect(res.validItems).toHaveLength(5);
    expect(res.duplicateItems).toHaveLength(1);
    expect(res.invalidItems).toHaveLength(2);

    expect(res.validItems[0]).toMatchObject({
      text: 'forecast',
      meanings: [{ pos: 'v.', zh: '预测' }],
    });
    expect(res.validItems[2]).toMatchObject({
      text: 'flood',
      meanings: [
        { pos: 'n.', zh: '洪水' },
        { pos: 'v.', zh: '淹没' },
      ],
    });
    expect(res.validItems[3]).toMatchObject({
      text: 'heat wave',
      meanings: [{ pos: 'phr.', zh: '热浪' }],
    });
    expect(res.validItems[4]).toMatchObject({
      text: 'be likely to do sth.',
      meanings: [{ pos: 'phr.', zh: '有可能做某事' }],
    });
  });
});
