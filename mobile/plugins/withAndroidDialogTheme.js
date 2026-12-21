const { withAndroidColors, withAndroidStyles } = require('expo/config-plugins');

/**
 * Expo config plugin: system dialogs (`Alert.alert`) in the app's own colours.
 *
 * Without it they use the AppCompat defaults, a grey box with teal capitals.
 * The colours mirror src/theme.ts, which a test keeps in step.
 */
const DIALOG_COLORS = Object.freeze({
  dialogBackground: '#25232a',
  dialogTextPrimary: '#f4f0e6',
  dialogTextSecondary: '#a9a59c',
  dialogAccent: '#d6ff4b',
});

const DIALOG_STYLE = 'LoggeRythmAlertDialog';
const BUTTON_STYLE = 'LoggeRythmAlertDialogButton';

const DIALOG_STYLES = Object.freeze([
  {
    $: { name: DIALOG_STYLE, parent: 'ThemeOverlay.AppCompat.Dialog.Alert' },
    item: [
      ['colorBackgroundFloating', '@color/dialogBackground'],
      ['colorAccent', '@color/dialogAccent'],
      ['dialogCornerRadius', '20dp'],
      ['android:textColorPrimary', '@color/dialogTextPrimary'],
      ['android:textColorSecondary', '@color/dialogTextSecondary'],
      ['buttonBarPositiveButtonStyle', `@style/${BUTTON_STYLE}`],
      ['buttonBarNegativeButtonStyle', `@style/${BUTTON_STYLE}`],
      ['buttonBarNeutralButtonStyle', `@style/${BUTTON_STYLE}`],
    ].map(([name, value]) => ({ $: { name }, _: value })),
  },
  {
    $: { name: BUTTON_STYLE, parent: 'Widget.AppCompat.Button.ButtonBar.AlertDialog' },
    item: [
      ['android:textColor', '@color/dialogAccent'],
      ['android:textAllCaps', 'false'],
    ].map(([name, value]) => ({ $: { name }, _: value })),
  },
]);

function setNamed(entries, entry) {
  return [...entries.filter(({ $ }) => $.name !== entry.$.name), entry];
}

function addDialogColors(resources) {
  const color = Object.entries(DIALOG_COLORS).reduce(
    (entries, [name, value]) => setNamed(entries, { $: { name }, _: value }),
    resources.resources.color ?? [],
  );
  return { ...resources, resources: { ...resources.resources, color } };
}

function addDialogStyles(resources) {
  const styles = resources.resources.style ?? [];
  const appTheme = styles.find(({ $ }) => $.name === 'AppTheme');
  if (appTheme === undefined) {
    throw new Error('styles.xml has no AppTheme to attach the dialog theme to');
  }
  const themed = {
    ...appTheme,
    item: setNamed(appTheme.item ?? [], { $: { name: 'alertDialogTheme' }, _: `@style/${DIALOG_STYLE}` }),
  };
  const style = DIALOG_STYLES.reduce(
    setNamed,
    styles.map((entry) => (entry === appTheme ? themed : entry)),
  );
  return { ...resources, resources: { ...resources.resources, style } };
}

function withAndroidDialogTheme(config) {
  const colored = withAndroidColors(config, (cfg) => {
    cfg.modResults = addDialogColors(cfg.modResults);
    return cfg;
  });
  return withAndroidStyles(colored, (cfg) => {
    cfg.modResults = addDialogStyles(cfg.modResults);
    return cfg;
  });
}

module.exports = withAndroidDialogTheme;
module.exports.DIALOG_COLORS = DIALOG_COLORS;
module.exports.addDialogColors = addDialogColors;
module.exports.addDialogStyles = addDialogStyles;
