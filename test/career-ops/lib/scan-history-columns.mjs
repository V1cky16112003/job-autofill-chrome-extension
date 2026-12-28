// A small stand-in, see ../url-key.mjs.
const COLUMNS = ['url', 'first_seen', 'portal', 'title', 'company', 'status', 'location'];

export const parsedScanHistory = (text) => text.split(/\r?\n/)
  .filter((line) => line.trim() && !line.startsWith('url\t'))
  .map((line) => line.split('\t'))
  .map((cells) => Object.fromEntries(COLUMNS.map((name, i) => [name, cells[i] ?? ''])));
