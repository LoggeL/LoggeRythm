const { NativeModules, Platform } = require('react-native');

function requireAndroidModule() {
  if (Platform.OS !== 'android') {
    throw new Error('LoggeRythm passkeys are available on Android only');
  }
  const module = NativeModules.LoggeRythmPasskeys;
  if (!module) {
    throw new Error('LoggeRythm passkeys native module is not linked');
  }
  return module;
}

module.exports = {
  // Both take the server's WebAuthn options JSON (as a string) and resolve the
  // credential JSON string Credential Manager produced. Failures reject with a
  // `passkey-*` code (see LoggeRythmPasskeysModule.kt).
  createPasskey: (requestJson) => requireAndroidModule().createPasskey(requestJson),
  getPasskey: (requestJson) => requireAndroidModule().getPasskey(requestJson),
};
