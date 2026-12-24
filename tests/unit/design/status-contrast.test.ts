import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { colors } from '@/lib/design/tokens';

const css = readFileSync(resolve(process.cwd(), 'app/globals.css'), 'utf8');

function cssColour(name: string): string {
  const match = css.match(new RegExp(`--color-${name}:\\s*(#[0-9A-Fa-f]{6})`));
  if (!match) throw new Error(`--color-${name} not found`);
  return match[1];
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('text colours meet WCAG 2.2 AA as small text', () => {
  for (const name of ['warning', 'success'] as const) {
    it(`${name} on white and on its soft background`, () => {
      expect(contrast(cssColour(name), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(cssColour(name), cssColour(`${name}-soft`))).toBeGreaterThanOrEqual(4.5);
      expect(colors.states[name]).toBe(cssColour(name));
    });
  }

  for (const name of ['danger', 'info', 'money'] as const) {
    it(`${name} on white and on its soft background`, () => {
      expect(contrast(cssColour(name), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(cssColour(name), cssColour(`${name}-soft`))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('grey text on white, the app background and soft surfaces', () => {
    for (const grey of [cssColour('text-muted'), cssColour('slate-500')]) {
      for (const bg of ['#FFFFFF', colors.background.app, colors.background.surfaceSoft]) {
        expect(contrast(grey, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
