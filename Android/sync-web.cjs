const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const frontend = path.resolve(__dirname, '../frontend');
const assets = path.join(__dirname, 'app/src/main/assets');
const publicAssets = path.join(assets, 'public');
if (!publicAssets.startsWith(assets + path.sep)) throw new Error('Unexpected Android assets path');
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
  cwd: frontend,
  stdio: 'inherit',
  // Android gets these values from a generated Gradle asset.
  env: { ...process.env, VITE_AMAP_KEY: ' ', VITE_AMAP_SECURITY_CODE: ' ' },
  ...(process.platform === 'win32' ? { shell: true } : {})
});
fs.rmSync(publicAssets, { recursive: true, force: true });
fs.cpSync(path.join(frontend, 'dist'), publicAssets, { recursive: true });
const config = JSON.parse(fs.readFileSync(path.join(frontend, 'capacitor.config.json'), 'utf8'));
config.android = { ...config.android, allowMixedContent: true };
fs.writeFileSync(path.join(assets, 'capacitor.config.json'), JSON.stringify(config, null, 2) + '\n');
console.log('Android web assets updated.');
