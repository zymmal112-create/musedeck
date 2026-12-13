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

function publicSettings(settings) {
  const copy = { ...(settings || {}) };
  if (copy.proxyPool && typeof copy.proxyPool === 'object') {
    const { password, passwordEnc, ...pool } = copy.proxyPool;
    copy.proxyPool = { ...pool, password: '', hasPassword: Boolean(password || passwordEnc) };
  }
  return copy;
}

function publicAgent(agent) {
  const { apiKey, apiKeyEnc, ...rest } = agent || {};
  return {
    ...rest,
    hasKey: Boolean(apiKey || apiKeyEnc),
  };
}

function publicState(state, runtime) {
  return {
    version: state.version,
    settings: publicSettings(state.settings),
    accounts: state.accounts.map(publicAccount),
    skills: state.skills,
    agents: (state.agents || []).map(publicAgent),
    groups: state.groups || [],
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

module.exports = { publicAccount, publicAgent, publicSettings, publicState, appInfo };
