import { Hono } from 'hono';
import {
  evaluatePronunciationSimilarity,
  extractEnglishSpeechText,
} from '../../../shared/phonetics';
import { authMiddleware } from '../middleware/auth';
import type { Env, HonoVariables } from '../types';

export const speechRouter = new Hono<{ Bindings: Env; Variables: HonoVariables }>();

/**
 * 单词与短语真人发音代理 (带 30 天强缓存头)
 */
speechRouter.get('/tts', async (c) => {
  const text = c.req.query('text');
  const accent = c.req.query('accent') || 'us';

  if (!text) {
    return c.text('Text required', 400);
  }

  // type=1 为英音, type=2 为美音
  const voiceType = accent === 'uk' ? '1' : '2';
  const upstreamUrl = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${voiceType}`;

  try {
    const upstreamResp = await fetch(upstreamUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });

    if (!upstreamResp.ok) {
      return c.text('Audio fetch failed', 502);
    }

    const audioBytes = await upstreamResp.arrayBuffer();
    return new Response(audioBytes, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'public, max-age=2592000, immutable', // 30天强缓存
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch {
    return c.text('Audio proxy error', 500);
  }
});

const WHISPER_TIMEOUT_MS = 5500;

function decodeBase64ToBytes(audioBase64: string): number[] {
  const binaryString = atob(audioBase64);
  const bytes = new Array<number>(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

async function runEnglishWhisperWithTimeout(
  ai: any,
  audioBase64: string,
  timeoutMs: number = WHISPER_TIMEOUT_MS
): Promise<{ executed: boolean; timedOut: boolean; text: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<'TIMEOUT'>((resolve) => {
    timer = setTimeout(() => resolve('TIMEOUT'), timeoutMs);
  });

  const runModel = async () => {
    try {
      // 首选 @cf/openai/whisper-large-v3-turbo：强制 language='en' + task='transcribe'，
      // 关闭 vad_filter（避免短单词首尾辅音被裁剪误判），不加无关 prompt（避免短音频幻觉）
      return await ai.run('@cf/openai/whisper-large-v3-turbo', {
        audio: audioBase64,
        language: 'en',
        task: 'transcribe',
        vad_filter: false,
        condition_on_previous_text: false,
      });
    } catch {
      // 回退到纯英文专用轻量模型 @cf/openai/whisper-tiny-en（绝不回退到无语言锁定的多语种模型）
      const bytes = decodeBase64ToBytes(audioBase64);
      return await ai.run('@cf/openai/whisper-tiny-en', { audio: bytes });
    }
  };

  try {
    const raced = await Promise.race([runModel(), timeoutPromise]);
    if (raced === 'TIMEOUT') {
      return { executed: false, timedOut: true, text: '' };
    }
    const text = typeof raced?.text === 'string' ? raced.text.trim() : '';
    return { executed: true, timedOut: false, text };
  } catch {
    return { executed: false, timedOut: false, text: '' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 跟读发音评测接口 (强制英文 Whisper + 音素评分，需要登录鉴权以防止 AI 额度被未授权滥用)
 * 严格区分“Whisper 执行后未识别到英文语音(返回 0 分)”与“超时/无 AI 绑定时显式传入文本转写”
 */
speechRouter.post('/evaluate', authMiddleware, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { targetText, recognizedTextFallback, audioBase64, homophones } = body;

  if (!targetText || typeof targetText !== 'string') {
    return c.json({ error: 'BAD_REQUEST', message: 'targetText is required' }, 400);
  }

  const validHomophones: string[] = Array.isArray(homophones)
    ? homophones.filter((h: any) => typeof h === 'string')
    : [];

  let rawRecognized = '';
  let whisperExecuted = false;
  let whisperTimedOut = false;

  // 若提供了音频且绑定了 Workers AI，调用强制英文 + 超时保护的 Whisper 转写
  if (audioBase64 && typeof audioBase64 === 'string' && c.env.AI && typeof c.env.AI.run === 'function') {
    const whisperRes = await runEnglishWhisperWithTimeout(c.env.AI, audioBase64);
    whisperExecuted = whisperRes.executed;
    whisperTimedOut = whisperRes.timedOut;
    rawRecognized = whisperRes.text;
  }

  // 仅当 Whisper 未执行（如超时、离线无 AI 绑定或浏览器本地 SpeechRecognition 兜底）时使用显式传回的转写文本
  if (!whisperExecuted && typeof recognizedTextFallback === 'string') {
    rawRecognized = recognizedTextFallback.trim();
  }

  // 强制提取纯英文识别结果，过滤任何中文或非拉丁字符干扰
  const recognized = extractEnglishSpeechText(rawRecognized);

  if (!recognized) {
    return c.json({
      recognizedText: '',
      score: 0,
      isAccurate: false,
      timedOut: whisperTimedOut,
      feedback: whisperTimedOut
        ? '云端 Whisper 服务响应超时，请重试或开启右上角「静音模式」继续学习'
        : rawRecognized
        ? '未检测到清晰英文发音（已忽略非英文干扰），请用英语清晰朗读目标词条'
        : '未检测到清晰英文语音，请靠近麦克风清晰朗读后再试',
    });
  }

  const result = evaluatePronunciationSimilarity(targetText, recognized, validHomophones);

  return c.json({
    recognizedText: recognized,
    score: result.score,
    isAccurate: result.isAccurate,
    timedOut: false,
    feedback: result.isAccurate ? '发音非常标准！' : '读音与目标略有偏差，请重听标准音对比后再试',
  });
});
