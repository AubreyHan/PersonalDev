import React, { useState, useEffect, useRef } from 'react';
import { Volume2, Mic, Square, Star, VolumeX, Play } from 'lucide-react';
import { playWordAudio } from '../../db/audioCache';
import { apiRequest } from '../../services/apiClient';
import {
  evaluatePronunciationSimilarity,
  extractEnglishSpeechText,
} from '@shared/phonetics';
import type { WordItem } from '@shared/types';

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

/**
 * 判断是否为 Safari / iOS WebKit 内核：
 * 在 Safari / iOS 上同时启动 MediaRecorder 与 webkitSpeechRecognition 会抢占麦克风音频会话，
 * 导致 MediaRecorder 被迫中断或采集 0 字节（误报录音时长太短）。
 */
function isSafariOrIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/i.test(ua);
  return isIOS || isSafari;
}

function createCompatibleMediaRecorder(stream: MediaStream): MediaRecorder {
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
      try {
        return new MediaRecorder(stream, {
          mimeType: 'audio/webm;codecs=opus',
          audioBitsPerSecond: 32000,
        });
      } catch {
        // 降级默认构造
      }
    }
  }
  return new MediaRecorder(stream);
}

interface StepPronunciationProps {
  word: WordItem;
  mode: 'study' | 'review';
  hasStageError?: boolean;
  initialPassCount?: number;
  onPassProgress?: (passCount: number) => void;
  onStepComplete: () => void;
  onPenaltyTriggered?: () => void;
}

export const StepPronunciation: React.FC<StepPronunciationProps> = ({
  word,
  mode,
  hasStageError = false,
  initialPassCount = 0,
  onPassProgress,
  onStepComplete,
  onPenaltyTriggered,
}) => {
  const [passCount, setPassCount] = useState(mode === 'review' ? 0 : initialPassCount);
  const [reviewRequiredConsecutive, setReviewRequiredConsecutive] = useState<1 | 2>(
    hasStageError ? 2 : 1
  );
  const targetRequired = mode === 'study' ? 3 : reviewRequiredConsecutive;

  const [isRecording, setIsRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState(0);
  const [evaluating, setEvaluating] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [lastScore, setLastScore] = useState<number | null>(null);
  const [showSilentFallbackCta, setShowSilentFallbackCta] = useState(false);
  const [studentAudioUrl, setStudentAudioUrl] = useState<string | null>(null);
  const [isSilentMode, setIsSilentMode] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const speechRecognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const localTranscriptRef = useRef<string>('');
  const localBestScoreRef = useRef<number>(-1);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordStartTimeRef = useRef<number>(0);
  const isStartingRef = useRef<boolean>(false);
  const parallelRecognitionActiveRef = useRef<boolean>(false);
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const studentAudioUrlRef = useRef<string | null>(null);
  const evalAbortControllerRef = useRef<AbortController | null>(null);

  const hasLocalSpeechRecognition = Boolean(getSpeechRecognitionCtor());

  const cancelInFlightEvaluation = () => {
    if (evalAbortControllerRef.current) {
      evalAbortControllerRef.current.abort();
      evalAbortControllerRef.current = null;
    }
    setEvaluating(false);
  };

  useEffect(() => {
    if (!isRecording) {
      setRecordingMs(0);
      return;
    }
    const interval = setInterval(() => {
      setRecordingMs(Date.now() - recordStartTimeRef.current);
    }, 100);
    return () => clearInterval(interval);
  }, [isRecording]);

  useEffect(() => {
    cancelInFlightEvaluation();
    setPassCount(mode === 'review' ? 0 : initialPassCount);
    setReviewRequiredConsecutive(hasStageError ? 2 : 1);
    if (studentAudioUrlRef.current) {
      URL.revokeObjectURL(studentAudioUrlRef.current);
      studentAudioUrlRef.current = null;
    }
    localTranscriptRef.current = '';
    localBestScoreRef.current = -1;
    setStudentAudioUrl(null);
    setFeedback(null);
    setLastScore(null);
    setShowSilentFallbackCta(false);
    playWordAudio(word.audioUsUrl, word.text);
  }, [word.normalizedText, mode]);

  useEffect(() => {
    return () => {
      cancelInFlightEvaluation();
      if (maxDurationTimerRef.current) clearTimeout(maxDurationTimerRef.current);
      if (studentAudioUrlRef.current) {
        URL.revokeObjectURL(studentAudioUrlRef.current);
      }
      if (speechRecognitionRef.current) {
        try {
          speechRecognitionRef.current.abort();
        } catch {
          // 忽略语音识别终止异常
        }
        speechRecognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  const stopLocalRecognition = () => {
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.stop();
      } catch {
        // 忽略重复停止异常
      }
      speechRecognitionRef.current = null;
    }
  };

  const startLocalRecognition = () => {
    localTranscriptRef.current = '';
    localBestScoreRef.current = -1;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    try {
      const recognition = new Ctor();
      recognition.lang = 'en-US';
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 5;

      recognition.onresult = (event: any) => {
        // 遍历所有候选转写结果，强制仅提取纯英文候选（过滤中文等非英文干扰），择优匹配目标词
        const candidates: string[] = [];
        for (let i = 0; i < event.results.length; i++) {
          const result = event.results[i];
          if (!result) continue;
          for (let altIdx = 0; altIdx < result.length; altIdx++) {
            const altText = extractEnglishSpeechText(result[altIdx]?.transcript || '');
            if (altText) candidates.push(altText);
          }
        }

        // 同时拼接最新完整句用于多词词组匹配
        const combinedPrimary: string[] = [];
        for (let i = 0; i < event.results.length; i++) {
          const first = extractEnglishSpeechText(event.results[i]?.[0]?.transcript || '');
          if (first) combinedPrimary.push(first);
        }
        if (combinedPrimary.length > 1) {
          candidates.push(combinedPrimary.join(' '));
        }

        for (const cand of candidates) {
          const sim = evaluatePronunciationSimilarity(word.text, cand, word.homophones);
          if (sim.score > localBestScoreRef.current) {
            localBestScoreRef.current = sim.score;
            localTranscriptRef.current = cand;
          }
        }
      };

      recognition.onerror = () => {
        // 本地语音识别不可用时静默回退到云端 Whisper
      };

      recognition.start();
      speechRecognitionRef.current = recognition;
    } catch {
      speechRecognitionRef.current = null;
    }
  };

  const stopRecording = () => {
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
    stopLocalRecognition();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const startRecording = async () => {
    if (evaluating || isStartingRef.current || isRecording) return;
    isStartingRef.current = true;
    setFeedback(null);
    setShowSilentFallbackCta(false);
    audioChunksRef.current = [];
    localTranscriptRef.current = '';
    localBestScoreRef.current = -1;
    parallelRecognitionActiveRef.current = false;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = createCompatibleMediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      recordStartTimeRef.current = Date.now();

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        setIsRecording(false);
        stream.getTracks().forEach((track) => track.stop());
        const duration = Date.now() - recordStartTimeRef.current;

        // 若启用了并行本地识别，等待最多 220ms 接收尾音转写；否则若尚未收到音频块，稍候 60ms 待最后一次 ondataavailable 落地
        if (parallelRecognitionActiveRef.current && localBestScoreRef.current < 75) {
          await new Promise((resolve) => setTimeout(resolve, 220));
        } else if (audioChunksRef.current.length === 0) {
          await new Promise((resolve) => setTimeout(resolve, 60));
        }

        const localTranscript = localTranscriptRef.current.trim();
        const hasAudioChunks = audioChunksRef.current.length > 0;

        if (!hasAudioChunks) {
          // 若本地语音识别已成功捕获读音，即使 MediaRecorder 音频块为空也直接完成评测
          if (localTranscript) {
            evaluateLocally(localTranscript, '本地语音评测：');
            return;
          }
          setLastScore(0);
          setShowSilentFallbackCta(true);
          setFeedback(
            duration < 150
              ? '点击过快（录音不足 0.2 秒），请点击麦克风完整读完后再点击结束'
              : '未采集到麦克风音频数据，请检查系统麦克风权限/输入设备，或切换「静音模式」继续'
          );
          return;
        }

        const audioBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });

        if (audioBlob.size === 0) {
          if (localTranscript) {
            evaluateLocally(localTranscript, '本地语音评测：');
            return;
          }
          setLastScore(0);
          setShowSilentFallbackCta(true);
          setFeedback('录音音频为空，请重试或开启「静音模式」继续学习');
          return;
        }

        if (studentAudioUrlRef.current) {
          URL.revokeObjectURL(studentAudioUrlRef.current);
        }
        const objUrl = URL.createObjectURL(audioBlob);
        studentAudioUrlRef.current = objUrl;
        setStudentAudioUrl(objUrl);

        if (duration < 150 && !localTranscript) {
          setFeedback('点击过快（录音不足 0.2 秒），请清晰读完单词后再点击结束');
          setLastScore(0);
          return;
        }

        await evaluateAudio(audioBlob, localTranscript);
      };

      // 使用 250ms timeslice 持续吐出音频分片，避免仅在 stop 时单次刷盘失败导致空块
      try {
        recorder.start(250);
      } catch {
        recorder.start();
      }

      // 仅在非 Safari/iOS 浏览器中并行启动 SpeechRecognition，避免 WebKit 抢占 AVAudioSession 导致 MediaRecorder 提前中断/录空
      const isOnline = typeof navigator === 'undefined' || navigator.onLine;
      if (hasLocalSpeechRecognition && (!isSafariOrIOS() || !isOnline)) {
        startLocalRecognition();
        parallelRecognitionActiveRef.current = true;
      }

      setIsRecording(true);

      // 8 秒最长自动停止保护
      maxDurationTimerRef.current = setTimeout(() => {
        stopRecording();
      }, 8000);
    } catch {
      stopLocalRecognition();
      setShowSilentFallbackCta(true);
      setFeedback('未能获取麦克风权限，您可开启右上角「静音模式」完成学习');
    } finally {
      isStartingRef.current = false;
    }
  };

  const toggleRecording = () => {
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  };

  const handleScoreResult = (score: number, msg: string) => {
    setLastScore(score);
    setShowSilentFallbackCta(false);

    if (score >= 75) {
      const nextCount = passCount + 1;
      setPassCount(nextCount);
      if (onPassProgress) onPassProgress(nextCount);

      if (mode === 'review' && nextCount < targetRequired) {
        setFeedback(`${msg}（已连对 ${nextCount} / ${targetRequired} 次，请再连续达标 1 次）`);
      } else {
        setFeedback(msg);
      }

      if (nextCount >= targetRequired) {
        setTimeout(onStepComplete, 400);
      }
    } else {
      if (mode === 'review') {
        // 复习模式下出错：清零当前连对计数并升级为连续 2 次达标
        setPassCount(0);
        setReviewRequiredConsecutive(2);
        if (onPassProgress) onPassProgress(0);
        setFeedback(`${msg}（连对已清零，本阶段需连续达标 2 次）`);
        if (onPenaltyTriggered) onPenaltyTriggered();
      } else {
        // 初学模式不清零已点亮星数
        setFeedback(msg);
      }
    }
  };

  const evaluateLocally = (localTranscript: string, sourceLabel: string) => {
    const englishTranscript = extractEnglishSpeechText(localTranscript);
    if (!englishTranscript) {
      if (hasLocalSpeechRecognition) {
        setShowSilentFallbackCta(true);
        handleScoreResult(0, `${sourceLabel}未检测到清晰英文语音，请用英语清晰朗读或开启「静音模式」`);
      } else {
        setLastScore(0);
        setShowSilentFallbackCta(true);
        setFeedback('当前浏览器离线不支持本地语音识别，请联网使用云端评测或开启「静音模式」继续');
      }
      return;
    }

    const result = evaluatePronunciationSimilarity(word.text, englishTranscript, word.homophones);
    const msg = result.isAccurate
      ? `${sourceLabel}发音标准！（识别为 "${englishTranscript}"）`
      : `${sourceLabel}读音略有偏差（识别为 "${englishTranscript}"），请重听标准音对比后再试`;
    handleScoreResult(result.score, msg);
  };

  const evaluateAudio = async (blob: Blob, localTranscript: string) => {
    // 极速通道：若浏览器本地语音识别已清晰命中 (>= 75 分)，立即通过，无需等待云端 Whisper
    const localSim = localTranscript
      ? evaluatePronunciationSimilarity(word.text, localTranscript, word.homophones)
      : null;
    if (localSim?.isAccurate) {
      handleScoreResult(localSim.score, `发音非常标准！（识别为 "${localTranscript}"）`);
      return;
    }

    // 离线双模兜底：使用浏览器本地 SpeechRecognition + 音素相似度评分
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      evaluateLocally(localTranscript, '离线语音评测：');
      return;
    }

    setEvaluating(true);
    const controller = new AbortController();
    evalAbortControllerRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 6500);

    const reader = new FileReader();
    reader.onloadend = async () => {
      try {
        const base64Audio = (reader.result as string)?.split(',')[1] || '';
        const res = await apiRequest('/api/speech/evaluate', {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            targetText: word.text,
            homophones: word.homophones,
            audioBase64: base64Audio,
            recognizedTextFallback: localTranscript || undefined,
          }),
        });

        if (res.timedOut) {
          if (localTranscript) {
            evaluateLocally(localTranscript, '本地语音降级评测：');
          } else {
            setLastScore(0);
            setShowSilentFallbackCta(true);
            setFeedback('云端 Whisper 服务响应较慢已超时，您可重试或切换「静音模式」直接继续');
          }
          return;
        }

        const cloudScore = res.score ?? 0;
        // 双引擎择优：若本地识别得分高于云端（如短音频被云端误剪），取较高分展示
        if (localSim && localSim.score > cloudScore) {
          evaluateLocally(localTranscript, '本地语音评测：');
          return;
        }

        const recognizedSuffix =
          res.recognizedText && !res.isAccurate ? `（识别为 "${res.recognizedText}"）` : '';
        handleScoreResult(cloudScore, `${res.feedback || '评测完成'}${recognizedSuffix}`);
      } catch (err: any) {
        const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
        // 云端评测超时或请求失败时，若本地语音识别已有结果则无缝降级本地评测
        if (localTranscript) {
          evaluateLocally(localTranscript, '本地语音降级评测：');
        } else {
          setLastScore(0);
          setShowSilentFallbackCta(true);
          setFeedback(
            isAbort
              ? '云端 Whisper 服务响应超时（超过 6.5 秒），请重试或切换「静音模式」继续学习'
              : '云端语音评测暂时不可用，请重试或开启「静音模式」继续学习'
          );
        }
      } finally {
        clearTimeout(timeoutId);
        if (evalAbortControllerRef.current === controller) {
          evalAbortControllerRef.current = null;
        }
        setEvaluating(false);
      }
    };
    reader.onerror = () => {
      clearTimeout(timeoutId);
      if (evalAbortControllerRef.current === controller) {
        evalAbortControllerRef.current = null;
      }
      setEvaluating(false);
      setLastScore(0);
      setFeedback('读取录音失败，请重试');
    };
    reader.readAsDataURL(blob);
  };

  const handleSilentPass = () => {
    const nextCount = passCount + 1;
    setPassCount(nextCount);
    if (onPassProgress) onPassProgress(nextCount);
    if (nextCount >= targetRequired) {
      setTimeout(onStepComplete, 300);
    }
  };

  const headingSizeClass = word.text.length > 14 ? 'text-2xl sm:text-4xl' : 'text-3xl sm:text-4xl';

  return (
    <div className="max-w-2xl mx-auto bg-white rounded-3xl p-4 sm:p-8 border border-slate-200/80 shadow-lg shadow-slate-200/40 animate-in fade-in zoom-in-95 duration-200 text-center">
      {/* 顶部阶段提示与星级进度 */}
      <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
        <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60 whitespace-nowrap shrink-0">
          <Mic className="w-3.5 h-3.5 shrink-0" />
          步骤 2.3：跟读评测
          <span className="hidden sm:inline">
            {mode === 'study'
              ? ' (累计 3 次达标)'
              : targetRequired === 2
              ? ' (需连续 2 次达标)'
              : ' (首遍达标即过)'}
          </span>
        </span>

        {/* 静音兜底开关 */}
        <button
          type="button"
          onClick={() => {
            if (!isSilentMode) {
              cancelInFlightEvaluation();
              stopRecording();
            }
            setIsSilentMode(!isSilentMode);
          }}
          className={`text-xs px-2.5 py-1 rounded-full border flex items-center gap-1 font-medium transition-colors whitespace-nowrap shrink-0 ${
            isSilentMode
              ? 'bg-amber-50 text-amber-700 border-amber-200'
              : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'
          }`}
          title="在图书馆等静音环境下切换"
        >
          {isSilentMode ? <VolumeX className="w-3 h-3 shrink-0" /> : <Volume2 className="w-3 h-3 shrink-0" />}
          <span className="sm:hidden">{isSilentMode ? '静音免开麦' : '静音模式'}</span>
          <span className="hidden sm:inline">{isSilentMode ? '静音免开麦中' : '静音环境开关'}</span>
        </button>
      </div>

      {/* 考核单词与音节展示 */}
      <div className="py-5 sm:py-6">
        <div className="flex items-center justify-center gap-2.5 sm:gap-3">
          <h2 className={`${headingSizeClass} font-extrabold text-slate-900 tracking-tight font-serif break-words min-w-0 leading-tight`}>
            {word.text}
          </h2>
          <button
            type="button"
            onClick={() => playWordAudio(word.audioUsUrl, word.text)}
            className="p-2 rounded-xl text-blue-600 bg-blue-50 hover:bg-blue-100 shrink-0"
            title="听标准示范音"
          >
            <Volume2 className="w-5 h-5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-slate-500 mt-2">
          {word.syllables && word.syllables !== word.text && (
            <span className="font-mono text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-xs font-bold">
              {word.syllables}
            </span>
          )}
          <span className="font-mono">{word.phoneticUs}</span>
        </div>

        {/* 星级进度 */}
        <div className="flex justify-center items-center gap-2 my-5">
          {Array.from({ length: targetRequired }).map((_, i) => (
            <Star
              key={i}
              className={`w-7 h-7 transition-all ${
                i < passCount
                  ? 'text-amber-400 fill-amber-400 scale-110 drop-shadow-sm'
                  : 'text-slate-200'
              }`}
            />
          ))}
        </div>

        {/* 录音按钮与评测动效 (点击切换开始/结束，桌面与移动端均稳定可靠) */}
        {!isSilentMode ? (
          <div className="space-y-4">
            <div className="flex justify-center">
              <button
                type="button"
                onClick={toggleRecording}
                disabled={evaluating}
                className={`w-20 h-20 rounded-full flex flex-col items-center justify-center shadow-xl transition-all disabled:opacity-50 ${
                  isRecording
                    ? 'bg-red-500 text-white scale-110 ring-4 ring-red-200 animate-pulse'
                    : 'bg-gradient-to-tr from-blue-600 to-indigo-600 text-white hover:scale-105 active:scale-95 shadow-blue-500/25'
                }`}
              >
                {isRecording ? <Square className="w-7 h-7 fill-white" /> : <Mic className="w-8 h-8" />}
              </button>
            </div>
            <p className="text-xs text-slate-400 select-none">
              {evaluating
                ? '正在通过 Whisper 评测发音（最长等待 6 秒）...'
                : isRecording
                ? `正在录音 (${(recordingMs / 1000).toFixed(1)}s)... 朗读完毕后再次点击结束评测`
                : '点击麦克风开始跟读'}
            </p>

            {/* 评测中允许随时取消或一键切换静音模式，杜绝卡死 */}
            {evaluating && (
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    cancelInFlightEvaluation();
                    setFeedback('已取消等待，您可重新跟读或切换静音模式继续');
                    setShowSilentFallbackCta(true);
                  }}
                  className="px-3 py-1 rounded-xl text-xs font-medium text-slate-500 bg-slate-100 hover:bg-slate-200 transition-colors"
                >
                  取消等待
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cancelInFlightEvaluation();
                    setIsSilentMode(true);
                  }}
                  className="px-3 py-1 rounded-xl text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 transition-colors"
                >
                  改用静音模式继续
                </button>
              </div>
            )}

            {/* 反馈信息 */}
            {feedback && (
              <div className="space-y-2">
                <div
                  className={`max-w-full break-words text-xs font-semibold py-1.5 px-3.5 rounded-2xl inline-block ${
                    (lastScore ?? 0) >= 75
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                  }`}
                >
                  {feedback}
                  {lastScore !== null && lastScore > 0 ? ` (${lastScore}分)` : ''}
                </div>
                {showSilentFallbackCta && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setIsSilentMode(true)}
                      className="px-4 py-1.5 rounded-xl text-xs font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 transition-colors"
                    >
                      一键切换静音模式继续下一步
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 我的录音 vs 标准音对比播放 */}
            {studentAudioUrl && (
              <div className="pt-2 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    const audio = new Audio(studentAudioUrl);
                    audio.play().catch(() => {});
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  回放我的录音
                </button>
                <button
                  type="button"
                  onClick={() => playWordAudio(word.audioUsUrl, word.text)}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium bg-blue-50 hover:bg-blue-100 text-blue-700 flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  重听标准音
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 bg-amber-50/80 rounded-2xl border border-amber-100 text-center space-y-3">
            <p className="text-xs text-amber-800">
              静音模式已开启：在心中默读并辨识发音后，点击下方完成一次读音打卡
            </p>
            <button
              type="button"
              onClick={handleSilentPass}
              className="px-5 py-2.5 rounded-xl text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 transition-colors shadow-sm"
            >
              默读完毕，点亮 1 颗星 ({passCount}/{targetRequired})
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
