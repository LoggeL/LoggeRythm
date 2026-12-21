import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import { colors } from '../src/theme';

const require = createRequire(import.meta.url);
const { DIALOG_COLORS, addDialogColors, addDialogStyles } = require('./withAndroidDialogTheme');

const styles = () => ({
  resources: {
    style: [{ $: { name: 'AppTheme', parent: 'Base' }, item: [{ $: { name: 'colorPrimary' }, _: '#000' }] }],
  },
});

describe('withAndroidDialogTheme', () => {
  it('uses the colours of the app theme', () => {
    expect(DIALOG_COLORS).toEqual({
      dialogBackground: colors.surfaceElevated,
      dialogTextPrimary: colors.textPrimary,
      dialogTextSecondary: colors.textSecondary,
      dialogAccent: colors.accent,
    });
  });

  it('attaches the dialog style to AppTheme, defines all it refers to, and can run twice', () => {
    const once = addDialogStyles(styles());
    const byName = Object.fromEntries(once.resources.style.map((style) => [style.$.name, style]));
    const attached = byName.AppTheme.item.find(({ $ }) => $.name === 'alertDialogTheme');
    expect(byName.AppTheme.item).toHaveLength(2);
    expect(byName).toHaveProperty(attached._.replace('@style/', ''));

    const defined = new Set([
      ...once.resources.style.map(({ $ }) => `@style/${$.name}`),
      ...addDialogColors({ resources: {} }).resources.color.map(({ $ }) => `@color/${$.name}`),
    ]);
    const references = once.resources.style.flatMap(({ item }) => item.map(({ _ }) => _)).filter((value) => value.startsWith('@'));
    expect(references.filter((reference) => !defined.has(reference))).toEqual([]);
    expect(addDialogStyles(once)).toEqual(once);
  });

  it('fails loudly without AppTheme', () => {
    expect(() => addDialogStyles({ resources: {} })).toThrow('no AppTheme');
  });
});
