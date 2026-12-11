/* Deletes the local database + uploads and re-seeds (admin from env, demo members, sample content). */
import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.join(process.cwd(), 'data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });

const { ensureSeed } = await import('../server/seed.js');
ensureSeed();
console.log('[reset] database recreated and seeded in', dataDir);
