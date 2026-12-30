// mobile/metro.config.js
//
// Metro was picking up `.env.auth.local` (a gitignored, personal notes file
// with local OAuth setup details — never imported by app code, per
// docs/AUTH.md) and trying to Babel-parse it as a JS module, breaking the
// whole bundle. Nothing in the source tree actually references it; whatever
// resolves it isn't a literal import Metro's dependency graph needs, so the
// fix is to keep Metro's crawler from ever touching `.env.*.local` files at
// all, rather than chasing the resolution path.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.resolver.blockList = /\.env\..*\.local$/;

module.exports = config;
