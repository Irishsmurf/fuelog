// Natural-language and optional Web Speech quick entry bar that populates Quick Log fields.
import { parseQuickFuelText, type ParsedQuickFuelEntry } from '@fuelog/core';
import { Mic, MicOff } from 'lucide-react';
import { type JSX, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  knownBrands: ReadonlyArray<string>;
  homeCurrency: string;
  isSaving: boolean;
  onApply: (parsed: ParsedQuickFuelEntry) => number;
}

type StatusTone = 'success' | 'warn' | 'error' | 'listening';

interface ParseStatus {
  tone: StatusTone;
  text: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstance {
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

type SpeechWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as SpeechWindow;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function extractTranscript(event: SpeechRecognitionEventLike): string {
  const results = event.results;
  if (!results) return '';
  const parts: string[] = [];
  for (let i = 0; i < results.length; i += 1) {
    const transcript = results[i]?.[0]?.transcript;
    if (typeof transcript === 'string' && transcript.trim()) {
      parts.push(transcript.trim());
    }
  }
  return parts.join(' ').trim();
}

const STATUS_CLASSES: Record<StatusTone, string> = {
  success: 'text-xs text-emerald-700 dark:text-emerald-400',
  warn: 'text-xs text-amber-700 dark:text-amber-200',
  error: 'text-xs text-red-700 dark:text-red-400',
  listening: 'text-xs text-amber-700 dark:text-amber-200',
};

export default function QuickParseBar({
  knownBrands,
  homeCurrency,
  isSaving,
  onApply,
}: Props): JSX.Element {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState<string>('');
  const [isListening, setIsListening] = useState<boolean>(false);
  const [status, setStatus] = useState<ParseStatus | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const applyRawTextRef = useRef<(raw: string) => void>(() => {});
  const isSavingRef = useRef<boolean>(isSaving);

  const speechCtor = getSpeechRecognitionCtor();
  const speechSupported = speechCtor !== null;

  useEffect(() => {
    return () => {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        try {
          recognition.abort?.();
        } catch {
          // Ignore abort errors if recognition has already stopped.
        }
      }
    };
  }, []);

  const applyRawText = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setStatus(null);
      return;
    }
    const parsed = parseQuickFuelText(trimmed, { knownBrands, homeCurrency });
    const appliedCount = onApply(parsed);
    if (appliedCount > 0) {
      setStatus({
        tone: 'success',
        text: t('quickLog.quickParse.applied', { count: appliedCount }),
      });
    } else {
      setStatus({
        tone: 'warn',
        text: t('quickLog.quickParse.noMatch'),
      });
    }
  };

  useEffect(() => {
    applyRawTextRef.current = applyRawText;
    isSavingRef.current = isSaving;
  });

  const handleApply = () => {
    if (isSaving) return;
    applyRawText(text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.nativeEvent.isComposing) handleApply();
    }
  };

  const stopListening = () => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors if recognition has already ended.
      }
    }
    setIsListening(false);
    setStatus((prev) => (prev?.tone === 'listening' ? null : prev));
  };

  const startListening = () => {
    if (isSaving || !speechCtor) return;
    if (recognitionRef.current) {
      stopListening();
    }

    const recognition = new speechCtor();
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.lang = i18n?.language || 'en';

    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setIsListening(false);

      const transcript = extractTranscript(event);
      setText(transcript);
      if (transcript && !isSavingRef.current) {
        applyRawTextRef.current(transcript);
      } else {
        setStatus((prev) => (prev?.tone === 'listening' ? null : prev));
      }
    };

    recognition.onerror = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setIsListening(false);
      setStatus({
        tone: 'error',
        text: t('quickLog.quickParse.voiceError'),
      });
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setIsListening(false);
      setStatus((prev) => (prev?.tone === 'listening' ? null : prev));
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setIsListening(true);
      setStatus({
        tone: 'listening',
        text: t('quickLog.quickParse.listening'),
      });
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setStatus({
        tone: 'error',
        text: t('quickLog.quickParse.voiceError'),
      });
    }
  };

  return (
    <div className="nocturne-card p-3.5 sm:p-4 space-y-2">
      <label
        htmlFor="quick-parse-input"
        className="block text-xs font-medium text-gray-700 dark:text-gray-400"
      >
        {t('quickLog.quickParse.label')}
      </label>

      <div className="flex items-center gap-2">
        <input
          id="quick-parse-input"
          type="text"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (status !== null && status.tone !== 'listening') {
              setStatus(null);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={t('quickLog.quickParse.placeholder')}
          disabled={isSaving}
          className="nocturne-input flex-1"
          autoComplete="off"
        />

        {speechSupported && (
          <button
            type="button"
            onClick={isListening ? stopListening : startListening}
            disabled={isSaving}
            aria-pressed={isListening}
            aria-label={isListening ? t('quickLog.quickParse.voiceStop') : t('quickLog.quickParse.voiceStart')}
            className={`inline-flex items-center justify-center shrink-0 rounded-lg border p-2 transition-colors disabled:opacity-45 disabled:pointer-events-none ${
              isListening
                ? 'border-amber-300 dark:border-brand-primary/50 bg-amber-100 text-amber-800 dark:bg-brand-primary/20 dark:text-amber-200'
                : 'border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-900/5 dark:hover:bg-gray-100/5'
            }`}
          >
            {isListening ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
          </button>
        )}

        <button
          type="button"
          onClick={handleApply}
          disabled={isSaving || !text.trim()}
          className="brand-button-secondary shrink-0 py-2 px-3 text-sm"
        >
          {t('quickLog.quickParse.apply')}
        </button>
      </div>

      {status && (
        <p role="status" className={STATUS_CLASSES[status.tone]}>
          {status.text}
        </p>
      )}
    </div>
  );
}
