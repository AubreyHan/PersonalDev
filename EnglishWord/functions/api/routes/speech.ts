import { Hono } from 'hono';
import { evaluatePronunciationSimilarity } from '../../../shared/phonetics';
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

/**
 * 跟读发音评测接口 (Cloudflare Workers AI Whisper + 音素评分，需要登录鉴权以防止 AI 额度被未授权滥用)
 * 严格区分“Whisper 执行后未识别到语音(返回 0 分)”与“本地无 AI 绑定时显式传入文本转写”
 */
speechRouter.post('/evaluate', authMiddleware, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { targetText, recognizedTextFallback, audioBase64 } = body;

  if (!targetText || typeof targetText !== 'string') {
    return c.json({ error: 'BAD_REQUEST', message: 'targetText is required' }, 400);
  }

  let recognized = '';
  let whisperExecuted = false;

  // 若提供了音频且绑定了 Workers AI，调用 Whisper 转写
  if (audioBase64 && typeof audioBase64 === 'string' && c.env.AI && typeof c.env.AI.run === 'function') {
    try {
      const binaryString = atob(audioBase64);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      const whisperResp: any = await c.env.AI.run('@cf/openai/whisper', {
        audio: [...bytes],
      });

      whisperExecuted = true;
      recognized = typeof whisperResp?.text === 'string' ? whisperResp.text.trim() : '';
    } catch {
      whisperExecuted = false;
    }
  }

  // 仅当 Whisper 未执行（如浏览器本地 SpeechRecognition 已给出识别文本，或离线无 AI 绑定）时使用显式传回的转写文本
  if (!whisperExecuted && typeof recognizedTextFallback === 'string') {
    recognized = recognizedTextFallback.trim();
  }

  if (!recognized) {
    return c.json({
      recognizedText: '',
      score: 0,
      isAccurate: false,
      feedback: '未检测到清晰语音，请靠近麦克风清晰朗读后再试',
    });
  }

  const result = evaluatePronunciationSimilarity(targetText, recognized);

  return c.json({
    recognizedText: recognized,
    score: result.score,
    isAccurate: result.isAccurate,
    feedback: result.isAccurate ? '发音非常标准！' : '读音与目标略有偏差，请重听标准音对比后再试',
  });
});
