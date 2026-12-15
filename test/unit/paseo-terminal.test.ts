import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PaseoBackend } from '../../src/backend/paseo.ts';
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
