import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CUSTOM_COLORS,
  parseThemeCode,
  resolveThemeColors,
  themeKeyForReader,
  withoutCustomTheme,
} from '@/lib/ui/themes';

const code = (data: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(data))));

describe('theme share codes', () => {
  it('reads a code, filling missing colours', () => {
    const theme = parseThemeCode(`  ${code({ n: '夜', c: { surface: '#111', accent: 'rgb(1, 2, 3)' } })}\n`);
    expect(theme.name).toBe('夜');
    expect(theme.rejected).toBe(0);
    expect(theme.colors).toEqual({
      ...DEFAULT_CUSTOM_COLORS,
      surface: '#111',
      surfaceAlt: '#111',
      accent: 'rgb(1, 2, 3)',
      accentHover: 'rgb(1, 2, 3)',
    });
  });

  it('takes over only colours', () => {
    const theme = parseThemeCode(code({
      n: 'x'.repeat(80),
      c: { background: 'red;}*{display:none', text: 'url(x)', accent: 'var(--a)', success: '#0f0', extra: '#000' },
    }));
    expect(theme.rejected).toBe(3);
    expect(theme.colors.background).toBe(DEFAULT_CUSTOM_COLORS.background);
    expect(theme.colors.text).toBe(DEFAULT_CUSTOM_COLORS.text);
    expect(theme.colors.accent).toBe(DEFAULT_CUSTOM_COLORS.accent);
    expect(theme.colors.success).toBe('#0f0');
    expect(theme.colors).not.toHaveProperty('extra');
    expect(theme.name).toHaveLength(32);
  });

  it('ignores a name that is not text', () => {
    expect(parseThemeCode(code({ n: { a: 1 }, c: {} })).name).toBe('');
  });

  it('refuses other text', () => {
    expect(() => parseThemeCode('hello!')).toThrow();
    expect(() => parseThemeCode(code({ n: 'no colours' }))).toThrow();
    expect(() => parseThemeCode(code(null))).toThrow();
  });

  it('resolves stored custom themes to safe colours', () => {
    const colors = resolveThemeColors('custom_1', [{ id: 'custom_1', colors: { accent: 'x}', text: '#fff' } }]) as Record<string, string>;
    expect(colors.text).toBe('#fff');
    expect(colors.accent).toBe(DEFAULT_CUSTOM_COLORS.accent);
  });
});

describe('deleting a custom theme', () => {
  const themes = [
    { id: 'custom_1', name: 'a', colors: {} },
    { id: 'custom_2', name: 'b', colors: {} },
  ];

  it('resets whatever used it', () => {
    const patch = withoutCustomTheme(
      { customThemes: themes, theme: 'custom_1', selectedThemeId: 'custom_1', ttuThemeOverride: 'custom_1', yatsuThemeOverrideId: 'custom_1', yomiyasuThemeOverride: 'custom_2' },
      'custom_1',
    );
    expect(patch).toEqual({
      customThemes: [themes[1]],
      theme: 'dark-amber',
      selectedThemeId: null,
      customColors: null,
      ttuThemeOverride: 'global',
      ttuThemeOverrideId: null,
      ttuCustomColors: null,
      yatsuThemeOverride: 'global',
      yatsuThemeOverrideId: null,
      yatsuCustomColors: null,
    });
  });

  it('leaves the selection alone when it was not selected', () => {
    expect(withoutCustomTheme({ customThemes: themes, theme: 'custom_2' }, 'custom_1')).toEqual({ customThemes: [themes[1]] });
  });

  it('knows which readers have their own theme', () => {
    expect(themeKeyForReader('ttsu')).toBe('ttu');
    expect(themeKeyForReader('yomiyasu')).toBe('yomiyasu');
    expect(themeKeyForReader('syosetu')).toBeUndefined();
  });
});
