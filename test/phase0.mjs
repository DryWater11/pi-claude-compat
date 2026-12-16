// Offline SDK experiment, not the shipping extension. Run via sh test/phase0.sh.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { CombinedAutocompleteProvider } from '@earendil-works/pi-tui';
import { Type } from 'typebox';

const home = process.env.CF_PROBE_HOME;
assert.ok(home && home === process.env.HOME, 'Run via sh test/phase0.sh');
const cwd = join(home, 'project');
const agentDir = join(home, 'agent');
mkdirSync(cwd, { recursive: true });
process.chdir(cwd);
for (const name of ['review', 'taken', 'claude:taken']) {
  const dir = join(agentDir, 'skills', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Native fixture\n---\nNATIVE ${name}`);
}

const rows = new Map([
  ['cf-normal', 'on'], ['cf-brief', 'name-only'], ['cf-manual', 'user-only'],
  ['cf-hidden', 'off'], ['cf-auto', 'agent-only'], ['review', 'on'], ['taken', 'on'],
]);
const faux = fauxProvider();
const errors = [];
const starts = [];
let provider;
function probe(pi) {
  pi.registerProvider(faux.provider);
  const registry = new Map();
  pi.on('session_start', ({ reason }, ctx) => {
    starts.push([reason, ctx.isProjectTrusted()]);
    const commands = new Set(pi.getCommands().map(c => c.name));
    for (const [name, mode] of rows) {
      const key = commands.has(`skill:${name}`) ? `claude:${name}` : name;
      if (!commands.has(`skill:${key}`)) registry.set(key, mode);
    }
    const items = [...registry].filter(([, mode]) => !['off', 'agent-only'].includes(mode))
      .map(([name]) => ({ value: `skill:${name}`, label: `skill:${name}` }));
    ctx.ui.addAutocompleteProvider(current => ({
      applyCompletion: current.applyCompletion.bind(current),
      async getSuggestions(lines, row, col, options) {
        const original = await current.getSuggestions(lines, row, col, options);
        const prefix = lines[row].slice(0, col);
        if (row || !/^\/[^\s/]*$/.test(prefix)) return original;
        const extra = items.filter(item => item.value.startsWith(prefix.slice(1)));
        return extra.length ? { prefix, items: [...(original?.items ?? []), ...extra] } : original;
      },
    }));
  });
  pi.on('input', ({ text }) => {
    const match = /^\/skill:(\S+)\s*([\s\S]*)$/.exec(text);
    if (!match || !registry.has(match[1])) return { action: 'continue' };
    if (['off', 'agent-only'].includes(registry.get(match[1]))) return { action: 'handled' };
    return { action: 'transform', text: `CLAUDE ${match[1]} ${match[2]}` };
  });
  pi.on('before_agent_start', event => {
    event.systemPromptOptions.sections.claude_skills = [...registry]
      .filter(([, mode]) => !['off', 'user-only'].includes(mode))
      .map(([name, mode]) => mode === 'name-only' ? name : `${name}: description-${name}`)
      .join('\n');
  });
  pi.registerTool({
    name: 'claude_skill', label: 'Claude skill', description: 'Load a listed skill',
    parameters: Type.Object({ name: Type.String() }),
    async execute(_id, { name }) {
      const allowed = ['on', 'name-only', 'agent-only'].includes(registry.get(name));
      return { content: [{ type: 'text', text: allowed ? `BODY ${name}` : 'unavailable' }], details: {} };
    },
  });
}

const settingsManager = SettingsManager.inMemory();
const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, extensionFactories: [probe] });
const trusted = process.argv[2] === 'true';
await resourceLoader.reload({ resolveProjectTrust: async () => trusted });
const { session } = await createAgentSession({
  cwd, agentDir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(cwd), model: faux.getModel(),
});
try {
  await session.bindExtensions({
    onError: error => errors.push(error),
    uiContext: { addAutocompleteProvider(factory) {
      provider = factory(new CombinedAutocompleteProvider([{ name: 'skill:review' }], cwd));
    } },
  });
  assert.deepEqual(errors, []);
  const prefix = '/skill:';
  const result = await provider.getSuggestions([prefix], 0, prefix.length, { signal: new AbortController().signal });
  assert.deepEqual(result.items.map(i => i.value), ['skill:review', 'skill:cf-normal', 'skill:cf-brief', 'skill:cf-manual', 'skill:claude:review']);
  assert.equal(provider.applyCompletion([prefix], 0, prefix.length, result.items[1], result.prefix).lines[0], '/skill:cf-normal ');
  console.log('PASS completion merge, filtering, insertion and occupied fallback');

  for (const name of ['cf-hidden', 'cf-auto']) await session.prompt(`/skill:${name}`);
  assert.equal(faux.state.callCount, 0);
  assert.equal(session.messages.length, 0);
  let request;
  for (const [command, expected] of [
    ['review', 'NATIVE review'], ['claude:review', 'CLAUDE claude:review arg'],
    ['claude:taken', 'NATIVE claude:taken'], ['cf-normal', 'CLAUDE cf-normal arg'],
    ['cf-brief', 'CLAUDE cf-brief arg'], ['cf-manual', 'CLAUDE cf-manual arg'],
  ]) {
    faux.setResponses([context => {
      request = context;
      return fauxAssistantMessage('ok');
    }]);
    await session.prompt(`/skill:${command} arg`);
    const user = session.messages.findLast(m => m.role === 'user');
    assert.ok(JSON.stringify(user.content).includes(expected), JSON.stringify(user));
  }
  console.log('PASS typed visibility, arguments and native precedence');
  // session.systemPrompt reverts to the base prompt after a turn. Check the actual request.
  const system = request.messages.find(m => m.role === 'system');
  const prompt = system.sections.claude_skills;
  const schema = system.toolsAdded.find(tool => tool.name === 'claude_skill');
  assert.ok(schema);
  assert.doesNotMatch(JSON.stringify(schema), /cf-/);
  assert.match(prompt, /cf-normal: description-cf-normal/);
  assert.match(prompt, /^cf-brief$/m);
  assert.match(prompt, /cf-auto: description-cf-auto/);
  assert.doesNotMatch(prompt, /cf-hidden|cf-manual|description-cf-brief|BODY cf-/);
  assert.match(system.sections.skills, /Native fixture/);
  console.log('PASS agent listing and native prompt preservation');
  for (const [name, mode] of rows) {
    if (!name.startsWith('cf-')) continue;
    faux.setResponses([fauxAssistantMessage(fauxToolCall('claude_skill', { name }), { stopReason: 'toolUse' }), fauxAssistantMessage('ok')]);
    await session.prompt('probe');
    const output = session.messages.findLast(m => m.role === 'toolResult');
    assert.equal(output?.content[0].text, ['off', 'user-only'].includes(mode) ? 'unavailable' : `BODY ${name}`);
  }
  console.log('PASS agent tool invocation matrix');
  await session.reload();
  assert.deepEqual(starts, [['startup', trusted], ['reload', trusted]]);
  assert.deepEqual(errors, []);
  console.log('PASS reload lifecycle');
} finally {
  session.dispose();
}
