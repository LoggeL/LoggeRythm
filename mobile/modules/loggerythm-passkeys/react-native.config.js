module.exports = {
  dependency: {
    platforms: {
      android: {
        sourceDir: './android',
        packageImportPath: 'import top.logge.loggerythm.passkeys.LoggeRythmPasskeysPackage;',
        packageInstance: 'new LoggeRythmPasskeysPackage()',
      },
    },
  },
};
