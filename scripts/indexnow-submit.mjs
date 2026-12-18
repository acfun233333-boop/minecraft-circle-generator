import fs from 'node:fs';
import path from 'node:path';

const KEY = 'f4c8a9e2b7d14036958e2a1c6f3b0d94';
const root = process.cwd();
const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
const urlList = [...sitemap.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
const first = new URL(urlList[0]);
const baseSeg = first.pathname.split('/').filter(Boolean)[0] || '';
const keyLocation = `https://${first.host}${baseSeg ? '/' + baseSeg : ''}/${KEY}.txt`;
const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: first.host, key: KEY, keyLocation, urlList }),
});
console.log('IndexNow', first.host, baseSeg, 'urls:', urlList.length, 'HTTP', res.status);
if (res.status >= 400) process.exit(1);
