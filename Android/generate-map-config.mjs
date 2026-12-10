import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../frontend/node_modules/vite/dist/node/index.js';

const frontend = fileURLToPath(new URL('../frontend/', import.meta.url));
const env = loadEnv('production', frontend, 'VITE_AMAP_');
const output = resolve(process.argv[2], 'public');
await mkdir(output, { recursive: true });
await writeFile(resolve(output, 'android-map-config.json'), JSON.stringify({
  key: env.VITE_AMAP_KEY?.trim() ?? '',
  security: env.VITE_AMAP_SECURITY_CODE?.trim() ?? ''
}));
