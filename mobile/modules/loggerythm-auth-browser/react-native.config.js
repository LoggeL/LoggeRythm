module.exports = {
  dependency: {
    platforms: {
      android: {
        sourceDir: './android',
        packageImportPath:
          'import top.logge.loggerythm.authbrowser.LoggeRythmAuthBrowserPackage;',
        packageInstance: 'new LoggeRythmAuthBrowserPackage()',
      },
    },
  },
};
