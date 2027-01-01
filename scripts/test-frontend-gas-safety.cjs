const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('src/App.tsx', 'utf8');

assert.match(source, /VITE_GAS_WEB_APP_URL/);
assert.doesNotMatch(source, /https:\/\/script\.google\.com\/macros\/s\//);
assert.match(source, /secureAction:\s*operation/);
assert.doesNotMatch(source, /action:\s*'secure_v2',\s*operation\s*,/);
assert.match(source, /secureAction:\s*'ping'/);
assert.match(source, /method:\s*'POST'/);

console.log('Frontend GAS staging safety contract tests passed');
