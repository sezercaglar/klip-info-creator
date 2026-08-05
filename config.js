// config.js
// Onizleme tablosunda islenecek MAKSIMUM veri satiri (baslik haric)
export const MAX_PREVIEW_ROWS = 200;

export const REMOTE_API_URL = 'https://divine-river-2cc3.szercglar.workers.dev/';
export const LOCAL_API_PROXY_URL = '/api/data';

const isLocalDev =
  typeof window !== 'undefined' &&
  ['localhost', '127.0.0.1'].includes(window.location.hostname);

export const API_URL = isLocalDev ? LOCAL_API_PROXY_URL : REMOTE_API_URL;
