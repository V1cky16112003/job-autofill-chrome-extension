// Questions in the terminal.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export async function ask(question, { hidden = false } = {}) {
  let quiet = false;
  // What is typed is shown by writing it back, so a password is kept off the screen by not writing.
  const output = new Writable({ write(chunk, encoding, done) { if (!quiet) process.stdout.write(chunk, encoding); done(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  // Ctrl-C, or no more input: stop here, rather than take it for an answer.
  const closed = new Promise((_, stop) => rl.once('close', () => stop(new Error('Stopped. Nothing more was changed; run it again to go on.'))));
  try {
    const answer = rl.question(question);
    quiet = hidden;
    return (await Promise.race([answer, closed])).trim();
  } finally {
    if (hidden) process.stdout.write('\n');
    closed.catch(() => {});
    rl.close();
  }
}

/** Enter means the answer in capitals. */
export async function confirm(question, yes = true, asker = ask) {
  const answer = (await asker(`${question} ${yes ? '[Y/n]' : '[y/N]'} `)).toLowerCase();
  return answer ? /^y(es)?$/.test(answer) : yes;
}
