#!/usr/bin/env node
'use strict';

// Delegates to unified multi-portal builder so Capacitor mobile builds output to dist-student/.
const { execFileSync } = require('child_process');
const path = require('path');

execFileSync(process.execPath, [path.join(__dirname, 'build-apps.js'), '--target=student'], {
  stdio: 'inherit'
});
