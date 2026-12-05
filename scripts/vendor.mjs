// Browser libraries served from vendor/ instead of public CDNs.
// Versions are pinned in package.json and integrity-checked by package-lock.json (npm ci).
// Served path (relative to the app) -> file or directory inside node_modules.
export const VENDOR = {
  'vendor/xlsx.full.min.js': 'xlsx/dist/xlsx.full.min.js',
  'vendor/jszip.min.js': 'jszip/dist/jszip.min.js',
  'vendor/FileSaver.min.js': 'file-saver/dist/FileSaver.min.js',
  'vendor/mammoth.browser.min.js': 'mammoth/mammoth.browser.min.js',
  'vendor/fontawesome/css/all.min.css': '@fortawesome/fontawesome-free/css/all.min.css',
  'vendor/fontawesome/webfonts': '@fortawesome/fontawesome-free/webfonts',
};
