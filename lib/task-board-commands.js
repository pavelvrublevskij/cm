const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Command stages: CM runs the stage's lines itself, one after another, in the ticket's folder.

const SHELLS = ['bash', 'sh', 'powershell', 'cmd'];
const ON_FAIL = ['stop', 'claude'];
const TAIL_LINES = 20;
const TAIL_CHARS = 8000;

const defaultShell = () => (process.platform === 'win32' ? 'cmd' : 'sh');

/** The lines to run: blank lines and # comments are skipped. */
function commandLines(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

/** On Windows, Git's bash first: a plain "bash" there may be WSL's. */
function bashPrograms() {
  if (process.platform !== 'win32') return ['bash'];
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')];
  const found = roots.filter(Boolean).map(r => path.join(r, 'Git', 'bin', 'bash.exe')).filter(p => fs.existsSync(p));
  return found.concat('bash');
}

/** How one line runs in the shell: programs tried in order, the next one when a program is not installed. */
function invocations(shell, line) {
  if (shell === 'bash') return bashPrograms().map(cmd => ({ cmd, args: ['-c', line] }));
  if (shell === 'sh') return [{ cmd: 'sh', args: ['-c', line] }];
  if (shell === 'powershell') {
    const args = ['-NoProfile', '-NonInteractive', '-Command', line];
    return (process.platform === 'win32' ? ['pwsh', 'powershell.exe'] : ['pwsh']).map(cmd => ({ cmd, args }));
  }
  return [{ cmd: 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }];
}

/** End a running line and everything it started. */
function kill(control) {
  control.killed = true;
  const child = control.child;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch (_) { try { child.kill('SIGTERM'); } catch (_) { /* gone */ } }
  }
}

const lastLines = text => text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').slice(-TAIL_LINES).join('\n');

/** Run one line: { code, tail }, code null when no program of the shell could start. */
function runLine(shell, line, opts, control, log) {
  const tried = invocations(shell, line);
  return new Promise(resolve => {
    const attempt = i => {
      if (i >= tried.length) { resolve({ code: null, tail: `${shell} not found` }); return; }
      const { cmd, args, verbatim } = tried[i];
      let out = '';
      let started = false;
      const child = spawn(cmd, args, {
        cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        windowsVerbatimArguments: !!verbatim, detached: process.platform !== 'win32'
      });
      control.child = child;
      const take = chunk => {
        const s = chunk.toString();
        log(s);
        out = (out + s).slice(-TAIL_CHARS);
      };
      child.on('spawn', () => { started = true; });
      child.stdout.on('data', take);
      child.stderr.on('data', take);
      child.on('error', e => {
        if (!started && e.code === 'ENOENT') attempt(i + 1);
        else resolve({ code: null, tail: e.message });
      });
      child.on('close', (code, signal) => {
        if (!started) return;
        resolve({ code: code === null ? (signal ? 1 : 0) : code, tail: lastLines(out) });
      });
    };
    attempt(0);
  });
}

/**
 * Run the lines one after another; the first that fails stops the rest. Everything they print is
 * appended to logFile. Returns { ok } , { killed } or { ok: false, line, code, tail }.
 */
async function runCommands({ lines, shell, cwd, env, logFile, title, control }) {
  const log = s => { try { fs.appendFileSync(logFile, s); } catch (_) { /* the log is only for reading */ } };
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  log(`\n=== ${new Date().toISOString()} · ${title} · ${shell} ===\n`);
  for (const line of lines) {
    if (control.killed) return { killed: true };
    log(`$ ${line}\n`);
    const { code, tail } = await runLine(shell, line, { cwd, env }, control, log);
    control.child = null;
    if (control.killed) { log('[stopped]\n'); return { killed: true }; }
    if (code !== 0) {
      log(code === null ? `[${tail}]\n` : `[exit ${code}]\n`);
      return { ok: false, line, code, tail };
    }
  }
  return { ok: true };
}

module.exports = { SHELLS, ON_FAIL, defaultShell, commandLines, invocations, runCommands, kill };
