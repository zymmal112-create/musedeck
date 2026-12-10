'use strict';

const { GITHUB_REPO } = require('./config');

function publicAccount(account) {
  const { password, passwordEnc, ...proxy } = account.proxy;
  return {
    ...account,
    proxy: {
      ...proxy,
      password: '',
      hasPassword: Boolean(password || passwordEnc),
    },
  };
}

function publicState(state, runtime) {
  return {
    version: state.version,
    settings: state.settings,
    accounts: state.accounts.map(publicAccount),
    skills: state.skills,
    runtime: runtime || {},
  };
}

function appInfo({ app, paths, version }) {
  return {
    name: app.getName(),
    version,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    dataDir: paths.dataDir,
    stateFile: paths.stateFile,
    logFile: `${paths.logDir}\\app.log`,
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    releasesUrl: GITHUB_REPO ? `https://github.com/${GITHUB_REPO}/releases/latest` : '',
  };
}

module.exports = { publicAccount, publicState, appInfo };
