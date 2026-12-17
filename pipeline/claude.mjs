// The one place Claude is started.
import { spawn } from 'node:child_process';

export function claudeArgs(config, prompt) {
  // G:\x\career-ops -> //g/x/career-ops, /Users/a -> //Users/a
  const fence = config.careerOpsDir.replace(/\\/g, '/').replace(/\/+$/, '')
    .replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
  return ['-p', prompt,
    '--restricted', '--strict-mcp-config',
    '--tools', 'Read,Glob,Grep,Write,Edit,WebSearch',
    '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
    '--allowedTools', 'WebSearch',
    '--add-dir', config.dataDir,
    '--disallowedTools', `Edit(/${fence}/**)`,
    '--output-format', 'json'];
}

export function runClaude(config, prompt, timeoutMs = 20 * 60_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.claude, claudeArgs(config, prompt),
      { cwd: config.careerOpsDir, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    // A hung run would hold the job lock forever. Do not wait for 'close': a grandchild can keep the pipes open.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: 1, stdout: `Claude timed out after ${timeoutMs / 60_000} minutes.` });
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    // Sign-in errors may reach only stderr.
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: code !== 0 && !out.trim() ? err : out });
    });
  });
}
