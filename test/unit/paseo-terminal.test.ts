import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PaseoBackend, probePaseo, PASEO_VERSION } from '../../src/backend/paseo.ts';
import { cloneDefaultConfig, envOverrides, validateConfig } from '../../src/config/schema.ts';
import { selectBackend } from '../../src/runtime/runtime.ts';

test('Paseo selection fails closed on invalid context and never overrides child mode', async () => {
  assert.equal(validateConfig({ backend: 'paseo' }, 'global').value.backend, 'paseo');
  assert.equal(envOverrides({ PI_INTERACTIVE_SUBAGENTS_BACKEND: 'paseo' }).value.backend, 'paseo');
  const env = { PASEO_AGENT_ID: 'invalid' };
  for (const backend of ['auto', 'paseo'] as const) {
    const config = { ...cloneDefaultConfig(), backend };
    const result = await selectBackend(config, env, 'parent', []);
    assert.equal(result.prerequisites.reason, 'paseo_unavailable');
    const child = await selectBackend(config, { ...env, PI_INTERACTIVE_SUBAGENT: '1' }, 'parent', []);
    assert.equal(child.prerequisites.reason, 'child_mode');
  }
});

test('auto falls back to Paseo Terminal after hc and Rex are unavailable', {
  skip: typeof process.execve !== 'function' || process.platform === 'win32',
}, async () => {
  const agent = randomUUID();
  const env = { PATH: process.env.PATH, REX_BLOCK: 'block:' + randomUUID(), PASEO_AGENT_ID: agent,
    PASEO_WORKSPACE_ID: 'wks_test', PASEO_HOME: '/tmp' };
  const order: string[] = [];
  const selected = await selectBackend(cloneDefaultConfig(), env, 'parent', [],
    async () => { order.push('rex'); throw new Error('offline'); },
    async ([cmd]) => {
      order.push('paseo');
      if (cmd === '--version') return PASEO_VERSION;
      if (cmd === 'status') return JSON.stringify({ home: '/tmp', localDaemon: 'running',
        connectedDaemon: 'reachable', daemonVersion: PASEO_VERSION, serverId: 'srv_test' });
      return JSON.stringify([{ id: agent, workspaceId: env.PASEO_WORKSPACE_ID, provider: 'pi' }]);
    });
  assert.equal(order[0], 'rex');
  assert.ok(selected.backend instanceof PaseoBackend);
  assert.equal(selected.prerequisites.available, true);
});

test('Paseo startup can precede listing but launch still requires a verified parent', {
  skip: typeof process.execve !== 'function' || process.platform === 'win32',
}, async () => {
  const agent = randomUUID();
  const env = { PASEO_AGENT_ID: agent, PASEO_WORKSPACE_ID: 'wks_test', PASEO_HOME: '/tmp' };
  let cli = PASEO_VERSION, daemon = PASEO_VERSION;
  let rows: unknown[] = [];
  const run = async ([cmd]: string[]) => {
    if (cmd === '--version') return cli;
    if (cmd === 'status') return JSON.stringify({ home: '/tmp', localDaemon: 'running',
      connectedDaemon: 'reachable', daemonVersion: daemon, serverId: 'srv_test' });
    assert.equal(cmd, 'ls');
    return JSON.stringify(rows);
  };
  const context = await probePaseo(run, env, true);
  assert.equal(context.pending, true);
  await assert.rejects(probePaseo(run, env), /cannot verify parent/);
  rows = [{ id: agent, workspaceId: 'wks_other', provider: 'pi' }];
  await assert.rejects(probePaseo(run, env, true), /cannot verify parent/);
  rows = [{ id: agent, workspaceId: env.PASEO_WORKSPACE_ID, provider: 'pi' }];
  assert.equal((await probePaseo(run, env)).agent, agent);
  for (const version of ['0.21.4', '0.21.10']) {
    cli = daemon = version;
    assert.equal((await probePaseo(run, env)).version, version);
  }
  cli = '0.21.4';
  await assert.rejects(probePaseo(run, env, true), /CLI 0.21.4, daemon 0.21.10/);
  for (const version of ['0.21.2', '0.22.0', '0.21.4-beta']) {
    cli = daemon = version;
    await assert.rejects(probePaseo(run, env, true), /requires matching/);
  }
});

test('Paseo never controls foreign terminals or treats CLI failure as absence', async () => {
  const agent = randomUUID(), id = randomUUID(), terminal = `paseo:${id}`;
  const context = { agent, workspace: 'wks_test', server: 'srv_test' };
  const calls: string[][] = [];
  const backend = new PaseoBackend(async args => { calls.push(args); throw Error('offline'); }, context, 'parent', {});
  await assert.rejects(backend.kill(terminal), /unverified terminal/);
  assert.equal(calls.length, 0);
  backend.restore({ terminal, terminalName: 'probe', cwd: '/tmp', runId: 'run', runDir: '/tmp/test', labels: {
    paseoAgent: agent, paseoWorkspace: context.workspace, paseoServer: context.server, paseoTerminal: id,
    'interactive-subagents-parent': 'parent', 'interactive-subagents-run': 'run',
  } });
  await assert.rejects(backend.kill(terminal), /failed/);
  assert.ok(calls.length > 0 && calls.every(args => !args.includes('kill')));
});
