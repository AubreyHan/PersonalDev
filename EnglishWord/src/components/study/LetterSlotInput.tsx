import React, { useState, useEffect, useRef } from 'react';
import { tokenizeIntoSlots, groupTokensByWord, SlotToken } from '@shared/inflections';
import { isHomophoneMatch, isHomophonePrefix } from '@shared/phonetics';
import { playUiSfx } from '../../db/audioCache';
import { HelpCircle } from 'lucide-react';

interface LetterSlotInputProps {
  targetText: string;
  onComplete: () => void;
  onError?: () => void;
  onHintUsed?: () => void;
  homophones?: string[];
  onHomophoneDetected?: (matchedHomophone: string) => void;
  showHintButton?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  hintWarning?: string | null;
  resetSignal?: number;
}

export const LetterSlotInput: React.FC<LetterSlotInputProps> = ({
  targetText,
  onComplete,
  onError,
  onHintUsed,
  homophones = [],
  onHomophoneDetected,
  showHintButton = true,
  disabled = false,
  autoFocus = true,
  hintWarning = null,
  resetSignal = 0,
}) => {
  const [tokens, setTokens] = useState<SlotToken[]>([]);
  const [enteredLetters, setEnteredLetters] = useState<string[]>([]);
  const [homophoneBuffer, setHomophoneBuffer] = useState<string>('');
  const [isShaking, setIsShaking] = useState(false);
  const [showPeekHint, setShowPeekHint] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const tokenCountRef = useRef<number>(0);

  useEffect(() => {
    const t = tokenizeIntoSlots(targetText);
    tokenCountRef.current = t.length;
    setTokens(t);
    setEnteredLetters(new Array(t.length).fill(''));
    setHomophoneBuffer('');
    setShowPeekHint(false);

    if (autoFocus && !disabled) {
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [targetText, autoFocus, disabled]);

  useEffect(() => {
    if (resetSignal <= 0) return;
    setEnteredLetters(new Array(tokenCountRef.current).fill(''));
    setHomophoneBuffer('');
    if (autoFocus && !disabled) {
      inputRef.current?.focus();
    }
  }, [resetSignal, autoFocus, disabled]);

  const getCurrentSlotIndex = (currentLetters: string[]): number => {
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].isSlot && !currentLetters[i]) {
        return i;
      }
    }
    return tokens.length;
  };

  const buildCurrentTypedPrefix = (upToIndex: number, letters: string[]): string => {
    let out = '';
    for (let i = 0; i < upToIndex; i++) {
      out += tokens[i].isSlot ? letters[i] : tokens[i].char;
    }
    return out;
  };

  const triggerShakeError = () => {
    playUiSfx('error');
    setIsShaking(true);
    if (onError) onError();
    setTimeout(() => setIsShaking(false), 300);
  };

  const handleBackspace = () => {
    if (disabled || isShaking) return;
    if (homophoneBuffer.length > 0) {
      setHomophoneBuffer((prev) => prev.slice(0, -1));
      playUiSfx('type');
      return;
    }

    const updated = [...enteredLetters];
    for (let i = updated.length - 1; i >= 0; i--) {
      if (tokens[i]?.isSlot && updated[i]) {
        updated[i] = '';
        setEnteredLetters(updated);
        playUiSfx('type');
        break;
      }
    }
  };

  const handleCharacterInput = (char: string) => {
    if (disabled || isShaking) return;
    const currentIdx = getCurrentSlotIndex(enteredLetters);
    if (currentIdx >= tokens.length) return;

    // 词组输入中，空格键直接放行（因为空格位已作为静态分隔符自动跳过）
    if (char === ' ') {
      if (currentIdx > 0 && !tokens[currentIdx - 1]?.isSlot) {
        return;
      }
      return;
    }

    if (!/[a-zA-Z]/.test(char)) return;

    // 若已处于合法同音词试探拼写缓冲中，优先继续匹配同音词
    if (homophoneBuffer.length > 0) {
      const nextBuffer = homophoneBuffer + char;
      if (isHomophoneMatch(nextBuffer, targetText, homophones)) {
        playUiSfx('homophone');
        setHomophoneBuffer('');
        setEnteredLetters(new Array(tokens.length).fill(''));
        if (onHomophoneDetected) onHomophoneDetected(nextBuffer.toLowerCase());
        return;
      }
      if (isHomophonePrefix(nextBuffer, targetText, homophones)) {
        setHomophoneBuffer(nextBuffer);
        playUiSfx('type');
        return;
      }
      // 既不是目标词也不再符合同音词，清空缓冲并触发纠错
      setHomophoneBuffer('');
      triggerShakeError();
      return;
    }

    const expectedChar = tokens[currentIdx].char;
    if (char.toLowerCase() === expectedChar.toLowerCase()) {
      const updated = [...enteredLetters];
      updated[currentIdx] = expectedChar;
      setEnteredLetters(updated);
      playUiSfx('type');

      const nextIdx = getCurrentSlotIndex(updated);
      if (nextIdx >= tokens.length) {
        playUiSfx('success');
        setTimeout(onComplete, 250);
      }
      return;
    }

    // 未命中期望字母时，检查是否属于合法同音异义词（如考 right 时输入 write）
    if (homophones.length > 0) {
      const prefixSoFar = buildCurrentTypedPrefix(currentIdx, enteredLetters);
      const candidate = prefixSoFar + char;

      if (isHomophoneMatch(candidate, targetText, homophones)) {
        playUiSfx('homophone');
        setEnteredLetters(new Array(tokens.length).fill(''));
        if (onHomophoneDetected) onHomophoneDetected(candidate.toLowerCase());
        return;
      }
      if (isHomophonePrefix(candidate, targetText, homophones)) {
        setHomophoneBuffer(candidate);
        playUiSfx('type');
        return;
      }
    }

    triggerShakeError();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled || isShaking) return;

    if (e.key === 'Backspace') {
      e.preventDefault();
      handleBackspace();
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      handleCharacterInput(e.key);
    }
  };

  const handleMobileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (!val) return;
    for (const ch of Array.from(val)) {
      handleCharacterInput(ch);
    }
  };

  const handlePeekHint = () => {
    setShowPeekHint(true);
    if (onHintUsed) onHintUsed();
    setTimeout(() => setShowPeekHint(false), 3000);
  };

  const wordGroups = groupTokensByWord(tokens);
  const maxWordLen = wordGroups.reduce((max, group) => Math.max(max, group.length), 0);
  const currentSlotIndex = getCurrentSlotIndex(enteredLetters);

  let groupGapClass = 'gap-1 sm:gap-2';
  let slotSizeClass = 'w-9 h-12 sm:w-12 sm:h-16 rounded-xl text-xl sm:text-2xl border-b-4';
  let punctSizeClass = 'text-lg sm:text-2xl px-0.5';

  if (maxWordLen >= 17) {
    groupGapClass = 'gap-[1px] sm:gap-1';
    slotSizeClass = 'w-3.5 h-8 sm:w-6 sm:h-10 rounded sm:rounded-md text-[11px] sm:text-base border-b-2';
    punctSizeClass = 'text-xs sm:text-sm';
  } else if (maxWordLen >= 14) {
    groupGapClass = 'gap-[1px] sm:gap-1';
    slotSizeClass = 'w-[17px] h-9 sm:w-8 sm:h-11 rounded sm:rounded-lg text-xs sm:text-lg border-b-2 sm:border-b-[3px]';
    punctSizeClass = 'text-xs sm:text-base';
  } else if (maxWordLen >= 11) {
    groupGapClass = 'gap-0.5 sm:gap-1.5';
    slotSizeClass = 'w-5 h-10 sm:w-9 sm:h-12 rounded-md sm:rounded-xl text-sm sm:text-xl border-b-[3px] sm:border-b-4';
    punctSizeClass = 'text-sm sm:text-lg px-0.5';
  } else if (maxWordLen >= 8) {
    groupGapClass = 'gap-1 sm:gap-1.5';
    slotSizeClass = 'w-[26px] h-11 sm:w-11 sm:h-14 rounded-lg sm:rounded-xl text-lg sm:text-2xl border-b-[3px] sm:border-b-4';
    punctSizeClass = 'text-base sm:text-xl px-0.5';
  }

  return (
    <div className="flex flex-col items-center justify-center space-y-4 my-4 w-full">
      {/* 兼容桌面键盘与移动端软键盘的隐藏捕获输入框 */}
      <input
        ref={inputRef}
        type="text"
        value=""
        onChange={handleMobileInputChange}
        onKeyDown={handleKeyDown}
        autoFocus={autoFocus}
        disabled={disabled}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        inputMode="text"
        aria-label="字母盲打输入框"
        className="fixed top-0 left-0 w-px h-px opacity-0 pointer-events-none text-base"
      />

      {/* 同音词/提示警告气泡 */}
      {hintWarning && (
        <div className="max-w-full break-words text-center px-4 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium animate-in fade-in">
          {hintWarning}
        </div>
      )}

      {/* 同音词试探输入指示 */}
      {homophoneBuffer && (
        <div className="max-w-full break-words text-center px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-mono font-semibold">
          正在识别拼写：{homophoneBuffer}...
        </div>
      )}

      {/* 短暂看一眼提示 */}
      {showPeekHint && (
        <div className="max-w-full break-words text-center px-4 py-1.5 rounded-2xl bg-blue-100 text-blue-800 text-xs font-mono font-bold tracking-wider animate-in fade-in">
          正确拼写：{targetText}
        </div>
      )}

      {/* 字母格子容器 (按单词边界分组换行，点击任意处聚焦隐藏 input，弹出手机键盘) */}
      <div
        onClick={() => inputRef.current?.focus()}
        className={`w-full max-w-full flex flex-wrap items-center justify-center gap-x-3.5 sm:gap-x-6 gap-y-2.5 px-1 py-2 sm:p-3 rounded-2xl cursor-text select-none transition-transform duration-150 ${
          isShaking ? 'translate-x-[-8px] animate-shake' : ''
        }`}
      >
        {wordGroups.map((group, gIdx) => (
          <div
            key={gIdx}
            className={`inline-flex items-center flex-nowrap shrink-0 ${groupGapClass}`}
          >
            {group.map((token) => {
              if (!token.isSlot) {
                return (
                  <span
                    key={token.index}
                    className={`text-slate-400 font-bold select-none ${punctSizeClass}`}
                  >
                    {token.char}
                  </span>
                );
              }

              const filled = enteredLetters[token.index];
              const isCurrentCursor = token.index === currentSlotIndex;

              return (
                <div
                  key={token.index}
                  className={`flex items-center justify-center font-mono font-bold transition-all ${slotSizeClass} ${
                    filled
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-500 shadow-sm'
                      : isCurrentCursor
                      ? 'bg-blue-50/70 border-blue-500 text-slate-800 ring-2 ring-blue-500/20'
                      : 'bg-slate-100 border-slate-300 text-transparent'
                  }`}
                >
                  {filled || (isCurrentCursor ? <span className="animate-pulse text-blue-500">_</span> : '')}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {wordGroups.length > 1 && (
        <p className="text-[11px] text-slate-400 text-center">
          词组盲打：空格已自动分隔，直接连输字母或按空格键均可
        </p>
      )}

      {/* 辅助按钮栏 */}
      {showHintButton && (
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={handlePeekHint}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors whitespace-nowrap"
          >
            <HelpCircle className="w-3.5 h-3.5 shrink-0" />
            看一眼提示 (重置当前进度)
          </button>
        </div>
      )}
    </div>
  );
};
