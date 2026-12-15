// Runs in the new PTY, never in the parent. No task or Pi arguments in shell history.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function main() {
  const dir = process.argv[2];
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) ||
      !process.stdin.isTTY || typeof process.execve !== 'function') process.exit(125);
  const { PASEO_TERMINAL_ID: id, PASEO_WORKSPACE_ID: workspace } = process.env;
  const file = name => path.join(dir, name);
  const publish = (name, data) => fs.writeFileSync(file(name), data, { flag: 'wx', mode: 0o600 });
  publish('claim', JSON.stringify({ id, workspace, cwd: fs.realpathSync('.') }));
  fs.renameSync(file('claim'), file('ready'));
  for (let i = 0; i < 400; i++) {
    if (!fs.existsSync(dir)) return process.exit(125);
    if (!fs.existsSync(file('grant'))) { await delay(25); continue; }
    const grant = JSON.parse(fs.readFileSync(file('grant'), 'utf8'));
    fs.unlinkSync(file('grant'));
    if (grant.id !== id || grant.workspace !== workspace || grant.expires < Date.now()) process.exit(125);
    const env = grant.env;
    for (const key of ['TERM', 'COLORTERM', 'TERM_PROGRAM', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'SSH_AUTH_SOCK']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    publish('accepted', id);
    process.execve(grant.argv[0], grant.argv, env);
    process.exit(126);
  }
  process.exit(125);
}
main().catch(() => process.exit(126));
