import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

// node --test runs this file in its own process. Isolate the SDK before importing it.
const packageRoot = resolve(import.meta.dirname, '..');
test('Pi loads the Claude Fork package and enforces policy on actual requests', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'claude-fork-sdk-'));
  const cwd = join(home, 'workspace');
  const agentDir = join(home, 'agent');
  const config = join(home, 'config');
  await mkdir(cwd);
  t.after(async () => {
    process.chdir(packageRoot);
    await rm(home, { recursive: true, force: true });
  });
  for (const key of Object.keys(process.env)) if (key !== 'PATH') delete process.env[key];
  Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: agentDir, CLAUDE_CONFIG_DIR: config });
  process.chdir(cwd);
  const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } = await import('@earendil-works/pi-coding-agent');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { CombinedAutocompleteProvider } = await import('@earendil-works/pi-tui');
  const faux = fauxProvider();
  const settingsManager = SettingsManager.inMemory();
  async function skill(root, name, frontmatter = '') {
    const path = join(root, 'skills', name, 'SKILL.md');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `---\ndescription: desc-${name}\n${frontmatter}\n---\nBODY-${name}: $ARGUMENTS`);
    return path;
  }
  const normal = await skill(config, 'normal', 'model: unsupported');
  await skill(config, 'synced/account/pdf');
  const sync = join(config, 'skills/synced/account');
  await writeFile(join(sync, '.last-complete-round'), 'done');
  await writeFile(join(sync, 'manifest.json'), JSON.stringify({ skills: [{ name: 'pdf', source: 'anthropic' }] }));
  await skill(config, 'brief');
  await skill(config, 'manual');
  await skill(config, 'hidden');
  await skill(config, 'auto', 'user-invocable: false');
  await skill(config, 'review');
  await skill(config, 'confirm');
  await skill(join(cwd, '.claude'), 'project');
  const late = await skill(join(home, 'late'), 'review');
  await writeFile(late, '---\ndescription: Native fixture\n---\nNATIVE-REVIEW');
  const settings = {
    skillOverrides: { brief: 'name-only', manual: 'user-invocable-only', hidden: 'off' },
    permissions: { ask: ['Skill(confirm)'] },
  };
  const save = () => writeFile(join(config, 'settings.json'), JSON.stringify(settings));
  await save();
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, additionalExtensionPaths: [packageRoot],
    extensionFactories: [pi => {
      pi.registerProvider(faux.provider);
      pi.on('resources_discover', () => ({ skillPaths: [dirname(late)] }));
    }],
  });
  await resourceLoader.reload({ resolveProjectTrust: async () => true });
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await createAgentSession({
    cwd, agentDir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(cwd), model: faux.getModel(),
  });
  t.after(() => session.dispose());
  const errors = [], confirmations = [], notices = [];
  let provider, approve = false;
  await session.bindExtensions({
    onError: error => errors.push(error),
    uiContext: {
      addAutocompleteProvider(factory) {
        provider = factory(new CombinedAutocompleteProvider([{ name: 'skill:review' }], cwd));
      },
      notify: message => notices.push(message),
      confirm: async (_title, question) => { confirmations.push(question); return approve; },
    },
  });
  assert.deepEqual(errors, []);
  assert.ok(session.getActiveToolNames().includes('claude_skill'));
  async function completions(prefix) {
    const result = await provider.getSuggestions([prefix], 0, prefix.length, { signal: new AbortController().signal });
    return result?.items.map(item => item.value) ?? [];
  }
  assert.deepEqual((await completions('/skill:')).sort(), [
    'skill:anthropic-skills:pdf', 'skill:brief', 'skill:claude:review', 'skill:confirm', 'skill:manual',
    'skill:normal', 'skill:pdf', 'skill:project', 'skill:review',
  ]);
  assert.ok((await completions('/nor')).includes('skill:normal'));
  settingsManager.setEnableSkillCommands(false);
  assert.deepEqual(await completions('/skill:nor'), []);

  let request;
  async function submit(input, options) {
    faux.setResponses([context => { request = context; return fauxAssistantMessage('ok'); }]);
    await session.prompt(input, options);
    assert.equal(faux.getPendingResponseCount(), 0, input);
    return JSON.stringify(session.messages.findLast(message => message.role === 'user').content);
  }
  async function blocked(input) {
    const count = session.messages.length;
    await session.prompt(input);
    assert.equal(session.messages.length, count, input);
  }
  async function tool(name) {
    faux.setResponses([fauxAssistantMessage(fauxToolCall('claude_skill', { name, args: 'arg' }), { stopReason: 'toolUse' }), fauxAssistantMessage('ok')]);
    await session.prompt('test tool');
    return session.messages.findLast(message => message.role === 'toolResult').content[0].text;
  }
  assert.match(await submit('/skill:normal two words'), /BODY-normal: two words/);
  const system = request.messages.find(m => m.role === 'system');
  assert.match(system.sections.skills, /Native fixture/);
  assert.match(system.sections.claude_skills, /^brief$/m);
  assert.match(system.sections.claude_skills, /normal: desc-normal/);
  assert.match(system.sections.claude_skills, /claude:review/);
  assert.doesNotMatch(system.sections.claude_skills, /manual|hidden|desc-brief|BODY-|SKILL.md/);
  assert.doesNotMatch(JSON.stringify(system.toolsAdded.find(t => t.name === 'claude_skill')), /manual|hidden|desc-brief/);
  assert.match(notices[0], /Model selection ignored/);
  assert.doesNotMatch(await submit('/skill:manual', { source: 'extension' }), /BODY-manual/);
  for (const name of ['pdf', 'anthropic-skills:pdf']) {
    assert.match(await submit(`/skill:${name} report`), /BODY-synced\/account\/pdf: report/);
  }
  assert.match(await submit('/skill:review'), /NATIVE-REVIEW/);
  assert.match(await submit('/skill:claude:review test'), /BODY-review: test/);
  assert.match(await submit('/skill:manual'), /BODY-manual/);
  await blocked('/skill:hidden');
  await blocked('/skill:auto');
  await blocked('/skill:confirm');
  assert.equal(confirmations.length, 1);
  assert.match(await tool('confirm'), /not approved/);
  approve = true;
  assert.match(await tool('confirm'), /BODY-confirm: arg/);
  assert.match(await submit('/skill:confirm yes'), /BODY-confirm: yes/);
  assert.equal(confirmations.length, 4);
  for (const name of ['manual', 'hidden', 'unknown']) assert.match(await tool(name), /unavailable/);
  for (const name of ['auto', 'brief']) assert.match(await tool(name), new RegExp(`BODY-${name}: arg`));

  await rm(normal);
  await blocked('/skill:normal');
  settings.skillOverrides.manual = 'off';
  settings.skillOverrides['anthropic-skills:pdf'] = 'off';
  await save();
  await session.reload();
  await blocked('/skill:manual');
  await blocked('/skill:pdf');
  await blocked('/skill:anthropic-skills:pdf');
  assert.equal(notices.length, 8);
  assert.deepEqual(errors, []);

  // A print-mode session has no UI. An ask must never be auto-approved;
  // untrusted project content must not be advertised or loadable by the tool.
  const headlessLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, additionalExtensionPaths: [packageRoot],
    extensionFactories: [pi => pi.registerProvider(faux.provider)],
  });
  await headlessLoader.reload({ resolveProjectTrust: async () => false });
  const { session: headless } = await createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader: headlessLoader,
    sessionManager: SessionManager.inMemory(cwd), model: faux.getModel(),
  });
  try {
    await headless.bindExtensions({ onError: error => errors.push(error) });
    await headless.prompt('/skill:confirm');
    assert.equal(headless.messages.length, 0);
    faux.setResponses([context => {
      request = context;
      return fauxAssistantMessage(fauxToolCall('claude_skill', { name: 'project' }), { stopReason: 'toolUse' });
    }, fauxAssistantMessage('ok')]);
    await headless.prompt('check');
    const listing = request.messages.find(m => m.role === 'system').sections.claude_skills;
    assert.match(listing, /brief/);
    assert.doesNotMatch(listing, /project/);
    assert.match(headless.messages.find(m => m.role === 'toolResult').content[0].text, /unavailable/);
    assert.deepEqual(errors, []);
  } finally {
    headless.dispose();
  }
});
