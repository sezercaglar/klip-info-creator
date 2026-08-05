// config.js
// Onizleme tablosunda islenecek MAKSIMUM veri satiri (baslik haric)
export const MAX_PREVIEW_ROWS = 200;

const REMOTE_API_URL = 'https://divine-river-2cc3.szercglar.workers.dev/';
const isLocalDev =
  typeof window !== 'undefined' &&
  ['localhost', '127.0.0.1'].includes(window.location.hostname);

export const API_URL = isLocalDev ? '/api/data' : REMOTE_API_URL;
