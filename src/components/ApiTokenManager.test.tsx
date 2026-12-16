import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import ApiTokenManager from './ApiTokenManager';
import en from '../i18n/locales/en.json';
import fr from '../i18n/locales/fr.json';
import de from '../i18n/locales/de.json';

const mockCreateToken = vi.fn<() => Promise<string>>();
const mockRevokeToken = vi.fn<() => Promise<void>>();

vi.mock('../context/ApiTokenContext', () => ({
  useApiTokens: () => ({
    tokens: [],
    loading: false,
    createToken: mockCreateToken,
    revokeToken: mockRevokeToken,
  }),
}));

const LOCALES = { en, fr, de } as const;
type TestedLocale = keyof typeof LOCALES;

async function createTestI18n(lng: TestedLocale) {
  const instance = i18next.createInstance();
  await instance.use(initReactI18next).init({
    lng,
    fallbackLng: 'en',
    resources: {
      en: { translation: en },
      fr: { translation: fr },
      de: { translation: de },
    },
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
  return instance;
}

describe('ApiTokenManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateToken.mockResolvedValue('fl_secret_123');
    mockRevokeToken.mockResolvedValue(undefined);
  });

  it.each<TestedLocale>(['en', 'fr', 'de'])(
    'renders real styled <code> elements in reveal modal configDesc for %s without raw tags or placeholders',
    async (lng) => {
      const locale = LOCALES[lng];
      const i18n = await createTestI18n(lng);

      const { container } = render(
        <I18nextProvider i18n={i18n}>
          <ApiTokenManager />
        </I18nextProvider>,
      );

      fireEvent.click(screen.getByRole('button', { name: locale.apiTokens.newToken }));
      fireEvent.change(screen.getByPlaceholderText(locale.apiTokens.tokenNamePlaceholder), {
        target: { value: 'Claude Desktop' },
      });
      fireEvent.click(screen.getByRole('button', { name: locale.apiTokens.generate }));

      expect(await screen.findByText(locale.apiTokens.reveal.title)).toBeInTheDocument();

      const codeElements = Array.from(container.querySelectorAll('code'));
      expect(codeElements).toHaveLength(2);
      expect(codeElements.map((el) => el.textContent)).toEqual([
        'claude_desktop_config.json',
        'mcpServers',
      ]);
      for (const el of codeElements) {
        expect(el).toHaveClass('bg-gray-100');
      }

      const bodyText = document.body.textContent ?? '';
      expect(bodyText).not.toContain('<code');
      expect(bodyText).not.toContain('{{');
    },
  );
});
