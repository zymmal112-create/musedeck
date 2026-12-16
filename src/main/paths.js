'use strict';

const path = require('node:path');
const fs = require('node:fs');

function resolveRuntimePaths({ app, argv = process.argv }) {
  const dataArg = argv.find((arg) => arg.startsWith('--data-dir='));
  let dataDir;
  if (dataArg) {
    dataDir = path.resolve(dataArg.slice('--data-dir='.length));
  } else if (process.env.PORTABLE_EXECUTABLE_DIR) {
    dataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'MuseDeckData');
  } else {
    dataDir = app.getPath('userData');
  }
  const stateFile = path.join(dataDir, 'state.json');
  const logDir = path.join(dataDir, 'logs');
  const partitionRoot = path.join(dataDir, 'Partitions');
  const mediaDir = path.join(dataDir, 'media');
  fs.mkdirSync(logDir, { recursive: true });
  return { dataDir, stateFile, logDir, partitionRoot, mediaDir };
}

module.exports = { resolveRuntimePaths };
