const childProcess = require('child_process');

// Keeps the PC from sleeping (idle sleep / hibernate) with one OS helper process while set(true).
// The helper watches CM's pid and exits on its own if CM dies without stopping it.

let spawnFn = childProcess.spawn;
let child = null;
// The helper could not start (e.g. systemd-inhibit missing) or ended on its own (e.g. no logind,
// blocked by policy): do not retry it.
let failed = false;

/** The helper command for a platform, or null where CM has none. */
function command(platform, pid) {
  if (platform === 'win32') {
    const script = [
      "$k = Add-Type -Name Power -Namespace CmKeepAwake -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
      // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
      '[void]$k::SetThreadExecutionState([uint32]2147483649)',
      `Wait-Process -Id ${pid}`
    ].join('; ');
    return {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
    };
  }
  if (platform === 'darwin') return { cmd: 'caffeinate', args: ['-i', '-w', String(pid)] };
  if (platform === 'linux') {
    return {
      cmd: 'systemd-inhibit',
      args: ['--what=sleep:idle', '--who=Claude Manager', '--why=A Claude session is working', 'tail', `--pid=${pid}`, '-f', '/dev/null']
    };
  }
  return null;
}

/** Start the helper when `on` and none runs; stop it when not `on`. */
function set(on) {
  if (on && !child && !failed) {
    const c = command(process.platform, process.pid);
    if (!c) return;
    const proc = spawnFn(c.cmd, c.args, { stdio: 'ignore', windowsHide: true });
    child = proc;
    proc.on('error', () => { failed = true; if (child === proc) child = null; });
    // Stopping it clears `child` first, so an exit while it is still the helper was not asked for.
    proc.on('exit', () => { if (child === proc) { failed = true; child = null; } });
  } else if (!on && child) {
    const proc = child;
    child = null;
    try { proc.kill(); } catch (_) {}
  }
}

function isOn() { return !!child; }

process.on('exit', () => set(false));

module.exports = {
  set,
  isOn,
  command,
  _setSpawn: fn => { spawnFn = fn; },
  _reset: () => { set(false); failed = false; spawnFn = childProcess.spawn; }
};
