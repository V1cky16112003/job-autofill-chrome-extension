// npm start: the server for the panel, and the daily scan if it was set up.
import { installed, rightNode, startDaily } from './n8n.mjs';

async function dailyScan() {
  const daily = installed();
  if (!daily) return;
  const stopped = (why) => console.error(`The daily scan is not running: ${why} Everything else works.`);
  if (!rightNode()) return stopped(`it needs Node 24, and this is ${process.versions.node}.`);
  if (!daily.ready) return stopped('this app was updated or moved. Run "npm run setup -- --daily".');
  try {
    const stop = await startDaily(() => stopped('n8n stopped. ~/.job-pipeline/n8n/n8n.log says why.'));
    process.on('exit', stop);
    console.log('The daily scan is running too. Turn it on or off in the panel, under Settings.');
  } catch (err) {
    stopped(err.message);
  }
}

try {
  const { listen } = await import('../server/server.js').catch((err) => {
    throw err.code === 'ERR_MODULE_NOT_FOUND' ? new Error('Run "npm install" in this folder first.') : err;
  });
  await listen();
  await dailyScan();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
