const { NativeModules, Platform } = require('react-native');

function requireAndroidModule() {
  if (Platform.OS !== 'android') {
    throw new Error('LoggeRythm auth browser is available on Android only');
  }
  const module = NativeModules.LoggeRythmAuthBrowser;
  if (!module) {
    throw new Error('LoggeRythm auth browser native module is not linked');
  }
  return module;
}

module.exports = {
  openAuthSession: (authUrl, redirectScheme) =>
    requireAndroidModule().openAuthSession(authUrl, redirectScheme),
};
