import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QuickParseBar from '../QuickParseBar';

let mockLanguage = 'en';

const mockT = (key: string, opts?: Record<string, unknown>) => {
  if (key === 'quickLog.quickParse.applied' && opts) {
    return `quickLog.quickParse.applied:${opts.count ?? ''}`;
  }
  return key;
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: mockLanguage },
  }),
}));

interface MockRecognitionInstance {
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
}

type SpeechWindow = Window & {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
};

function installMockSpeechRecognition(
  property: 'SpeechRecognition' | 'webkitSpeechRecognition' = 'SpeechRecognition',
) {
  const instances: MockRecognitionInstance[] = [];
  class MockSpeechRecognition implements MockRecognitionInstance {
    interimResults = true;
    maxAlternatives = 3;
    lang = '';
    onresult: MockRecognitionInstance['onresult'] = null;
    onerror: MockRecognitionInstance['onerror'] = null;
    onend: MockRecognitionInstance['onend'] = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();

    constructor() {
      instances.push(this);
    }
  }

  Object.defineProperty(window, property, {
    value: MockSpeechRecognition,
    configurable: true,
    writable: true,
  });

  return instances;
}

describe('QuickParseBar', () => {
  beforeEach(() => {
    mockLanguage = 'en';
    delete (window as SpeechWindow).SpeechRecognition;
    delete (window as SpeechWindow).webkitSpeechRecognition;
  });

  afterEach(() => {
    delete (window as SpeechWindow).SpeechRecognition;
    delete (window as SpeechWindow).webkitSpeechRecognition;
    vi.restoreAllMocks();
  });

  it('hides the mic button when SpeechRecognition is absent', () => {
    render(
      <QuickParseBar
        knownBrands={['Circle K']}
        homeCurrency="EUR"
        isSaving={false}
        onApply={vi.fn(() => 0)}
      />,
    );

    expect(screen.getByLabelText('quickLog.quickParse.label')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'quickLog.quickParse.apply' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /quickLog\.quickParse\.voice/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('parses text and invokes onApply on Fill click, showing applied status with count', () => {
    const onApply = vi.fn(() => 4);

    render(
      <QuickParseBar
        knownBrands={['Circle K', 'Shell']}
        homeCurrency="EUR"
        isSaving={false}
        onApply={onApply}
      />,
    );

    const input = screen.getByLabelText('quickLog.quickParse.label') as HTMLInputElement;
    const fillButton = screen.getByRole('button', { name: 'quickLog.quickParse.apply' });

    fireEvent.change(input, { target: { value: '   ' } });
    expect(fillButton).toBeDisabled();

    fireEvent.change(input, { target: { value: 'Spent €58 at circle k for 34.2L odo 84210' } });
    expect(fillButton).toBeEnabled();

    fireEvent.click(fillButton);

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        cost: 58,
        currency: 'EUR',
        fuelAmountLiters: 34.2,
        odometerKm: 84210,
        brand: 'Circle K',
      }),
    );

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('quickLog.quickParse.applied:4');
    expect(status).toHaveClass('text-emerald-700', 'dark:text-emerald-400');
  });

  it('applies on Enter key and prevents default form submission', () => {
    const onApply = vi.fn(() => 2);
    const onFormSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());

    render(
      <form onSubmit={onFormSubmit}>
        <QuickParseBar
          knownBrands={[]}
          homeCurrency="EUR"
          isSaving={false}
          onApply={onApply}
        />
      </form>,
    );

    const input = screen.getByLabelText('quickLog.quickParse.label');

    // Pressing Enter while empty still prevents outer form submission without invoking onApply.
    const emptyEnter = createEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    fireEvent(input, emptyEnter);
    expect(emptyEnter.defaultPrevented).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
    expect(onFormSubmit).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '50 euro 30L' } });
    const enterEvent = createEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    fireEvent(input, enterEvent);

    expect(enterEvent.defaultPrevented).toBe(true);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onFormSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:2');
  });

  it('shows noMatch warning when onApply returns 0 and clears stale status when edited', () => {
    const onApply = vi.fn(() => 0);

    render(
      <QuickParseBar
        knownBrands={[]}
        homeCurrency="EUR"
        isSaving={false}
        onApply={onApply}
      />,
    );

    const input = screen.getByLabelText('quickLog.quickParse.label');
    fireEvent.change(input, { target: { value: 'just drove around' } });
    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.apply' }));

    expect(onApply).toHaveBeenCalledTimes(1);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('quickLog.quickParse.noMatch');
    expect(status).toHaveClass('text-amber-700', 'dark:text-amber-200');

    fireEvent.change(input, { target: { value: 'just drove around 40' } });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('disables input, mic button, and fill button while isSaving is true', () => {
    installMockSpeechRecognition();

    render(
      <QuickParseBar
        knownBrands={[]}
        homeCurrency="EUR"
        isSaving={true}
        onApply={vi.fn(() => 0)}
      />,
    );

    expect(screen.getByLabelText('quickLog.quickParse.label')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'quickLog.quickParse.apply' })).toBeDisabled();
  });

  it('starts SpeechRecognition with config, populates transcript, and applies on onresult', () => {
    mockLanguage = 'fr';
    const instances = installMockSpeechRecognition('SpeechRecognition');
    const onApply = vi.fn(() => 3);

    render(
      <QuickParseBar
        knownBrands={['Circle K']}
        homeCurrency="EUR"
        isSaving={false}
        onApply={onApply}
      />,
    );

    const micButton = screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' });
    expect(micButton).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(micButton);

    expect(instances).toHaveLength(1);
    const recognition = instances[0];
    expect(recognition.interimResults).toBe(false);
    expect(recognition.maxAlternatives).toBe(1);
    expect(recognition.lang).toBe('fr');
    expect(recognition.start).toHaveBeenCalledTimes(1);

    const activeMic = screen.getByRole('button', { name: 'quickLog.quickParse.voiceStop' });
    expect(activeMic).toHaveAttribute('aria-pressed', 'true');
    expect(activeMic).toHaveClass('bg-amber-100', 'text-amber-800', 'dark:bg-brand-primary/20', 'dark:text-amber-200');
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.listening');

    act(() => {
      recognition.onresult?.({
        results: [
          [{ transcript: 'Spent 45 euro' }],
          [{ transcript: 'at Circle K for 28L' }],
        ],
      });
    });

    const input = screen.getByLabelText('quickLog.quickParse.label') as HTMLInputElement;
    expect(input.value).toBe('Spent 45 euro at Circle K for 28L');
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        cost: 45,
        currency: 'EUR',
        brand: 'Circle K',
        fuelAmountLiters: 28,
      }),
    );
    expect(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:3');

    // Late onend after result must not clear the applied status.
    act(() => {
      recognition.onend?.();
    });
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:3');
  });

  it('supports webkitSpeechRecognition fallback and stops on second click (onstop cancel)', () => {
    const instances = installMockSpeechRecognition('webkitSpeechRecognition');

    render(
      <QuickParseBar
        knownBrands={[]}
        homeCurrency="EUR"
        isSaving={false}
        onApply={vi.fn(() => 0)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' }));
    expect(instances).toHaveLength(1);
    expect(instances[0].start).toHaveBeenCalledTimes(1);

    const stopButton = screen.getByRole('button', { name: 'quickLog.quickParse.voiceStop' });
    fireEvent.click(stopButton);

    expect(instances[0].stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('resets listening state cleanly on onend when no speech is recognized', () => {
    const instances = installMockSpeechRecognition();

    render(
      <QuickParseBar
        knownBrands={[]}
        homeCurrency="EUR"
        isSaving={false}
        onApply={vi.fn(() => 0)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' }));
    expect(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStop' })).toHaveAttribute('aria-pressed', 'true');

    act(() => {
      instances[0].onend?.();
    });

    expect(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows voiceError and stops listening when onerror fires', () => {
    const instances = installMockSpeechRecognition();

    render(
      <QuickParseBar
        knownBrands={[]}
        homeCurrency="EUR"
        isSaving={false}
        onApply={vi.fn(() => 0)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' }));

    act(() => {
      instances[0].onerror?.();
    });

    expect(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.voiceError');

    // Late onend after error must not clear voiceError.
    act(() => {
      instances[0].onend?.();
    });
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.voiceError');
  });

  it('aborts active SpeechRecognition instance on unmount', () => {
    const instances = installMockSpeechRecognition();

    const { unmount } = render(
      <QuickParseBar
        knownBrands={[]}
        homeCurrency="EUR"
        isSaving={false}
        onApply={vi.fn(() => 0)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.voiceStart' }));
    expect(instances[0].abort).not.toHaveBeenCalled();

    unmount();
    expect(instances[0].abort).toHaveBeenCalledTimes(1);
  });
});
