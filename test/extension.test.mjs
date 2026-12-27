import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

// node --test runs this file in its own process. Isolate the SDK before importing it.
const packageRoot = resolve(import.meta.dirname, '..');
test('Pi loads the Claude Compat package and enforces policy on actual requests', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'pi-claude-compat-sdk-'));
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
  const { CombinedAutocompleteProvider, getKeybindings, visibleWidth } = await import('@earendil-works/pi-tui');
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
  const hidden = await skill(config, 'hidden');
  await writeFile(hidden, '---\ndescription: desc-hidden\n---\n!`noop` $ARGUMENTS\n\x1b]52;c;clipboard\x07');
  await skill(config, 'auto', 'user-invocable: false');
  await skill(config, 'review');
  await skill(config, 'confirm');
  await skill(join(cwd, '.claude'), 'project');
  const shadow = await skill(join(cwd, '.claude'), 'manual');
  await writeFile(shadow, '---\ndescription: shadow fixture\n---\nSHADOW');
  const late = await skill(join(home, 'late'), 'review');
  await writeFile(late, '---\ndescription: Native fixture\n---\nNATIVE-REVIEW');
  const settings = {
    skillOverrides: { brief: 'name-only', manual: 'user-invocable-only', hidden: 'off' },
    permissions: { ask: ['Skill(confirm)'] },
  };
  const save = () => writeFile(join(config, 'settings.json'), JSON.stringify(settings));
  await save();
  let commandRuns = 0;
  await mkdir(join(agentDir, 'prompts'), { recursive: true });
  await writeFile(join(agentDir, 'prompts', 'auto.md'), 'TEMPLATE-auto');
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, additionalExtensionPaths: [packageRoot],
    extensionFactories: [pi => {
      pi.registerProvider(faux.provider);
      pi.registerCommand('brief', { handler: async () => { commandRuns++; } });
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
  const keys = [], answers = [], frames = [], dialogErrors = [];
  async function inspect(sequence, inputs = []) {
    const count = session.messages.length;
    keys.push(...sequence);
    answers.push(...inputs);
    frames.length = 0;
    await session.prompt('/claude-skills');
    assert.deepEqual(dialogErrors, []);
    assert.deepEqual(keys, []);
    assert.deepEqual(answers, []);
    assert.equal(session.messages.length, count);
    return frames.join('\n');
  }
  await session.bindExtensions({
    mode: 'tui',
    onError: error => errors.push(error),
    uiContext: {
      input: async () => answers.shift(),
      async custom(factory) {
        const tui = { terminal: { rows: 32 }, requestRender() {} };
        let action;
        try {
          const component = factory(tui, { fg: (_, text) => text }, getKeybindings(), result => { action = result; });
          while (!action) {
            for (const width of [12, 90]) {
              const lines = component.render(width);
              for (const line of lines) {
                assert.ok(visibleWidth(line) <= width, line);
                assert.doesNotMatch(line, /\x1b\]|\x07/);
              }
              if (width === 90) frames.push(lines.join('\n'));
            }
            assert.ok(keys.length, 'unexpected dialog');
            component.handleInput(keys.shift());
          }
          return action;
        } catch (error) { dialogErrors.push(error); throw error; }
      },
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
  assert.ok((await completions('/nor')).includes('normal'));
  settingsManager.setEnableSkillCommands(false);
  assert.deepEqual(await completions('/skill:nor'), []);
  assert.deepEqual(await completions('/nor'), []);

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
  // The same routes work without the prefix. Pi's own commands and templates, and ordinary text, are left alone.
  assert.match(await submit('/normal two words'), /BODY-normal: two words/);
  assert.match(await submit('/anthropic-skills:pdf report'), /BODY-synced\/account\/pdf: report/);
  assert.match(await submit('/claude:review test'), /BODY-review: test/);
  assert.match(await submit('/auto'), /TEMPLATE-auto/);
  assert.match(await submit('/skill:brief'), /BODY-brief/);
  await blocked('/brief');
  assert.equal(commandRuns, 1);
  for (const text of ['/etc/hosts is a file', '/unknown text', '/review text', 'see /normal']) {
    assert.ok((await submit(text)).includes(text), text);
  }
  await blocked('/hidden');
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

  const esc = '\x1b', enter = '\r', down = '\x1b[B';
  const viewed = await inspect([down, 's', 'v', '/', esc], ['absent']);
  assert.match(viewed, /2\/\d+  Claude skills/);
  assert.match(viewed, /source: personal/);
  assert.match(viewed, /visibility: on/);
  assert.match(viewed, /No matching skills/);
  const preview = await inspect(['/', enter, 'r', 'p', esc, esc, esc], ['desc-hidden']);
  assert.match(preview, /Embedded shell expansion/);
  assert.match(preview, /!`noop` \$ARGUMENTS/);
  assert.match(preview, /�\]52;c;clipboard�/);
  assert.doesNotMatch(preview, /r invoke/);
  const shadowed = await inspect(['/', enter, 'r', esc, esc], ['shadow fixture']);
  assert.match(shadowed, /Shadowed by personal/);
  assert.doesNotMatch(shadowed, /r invoke/);
  await inspect(['/', enter, 'r', esc, esc], ['desc-manual', undefined]);
  approve = false;
  await inspect(['/', enter, 'r'], ['confirm', 'deny me']);
  assert.match(confirmations.at(-1), /deny me/);
  assert.match(notices.pop(), /not approved/);

  // pi.sendUserMessage starts a separate asynchronous turn.
  const finished = new Promise(resolve => {
    const unsubscribe = session.subscribe(event => {
      if (event.type === 'agent_end') { unsubscribe(); resolve(); }
    });
  });
  keys.push('/', enter, 'r');
  answers.push('desc-manual', 'from inspector');
  faux.setResponses([fauxAssistantMessage('ok')]);
  await session.prompt('/claude-skills');
  assert.deepEqual(dialogErrors, []);
  assert.deepEqual(keys, []);
  await finished;
  assert.match(JSON.stringify(session.messages.findLast(m => m.role === 'user')), /BODY-manual: from inspector/);
  assert.doesNotMatch(JSON.stringify(session.messages), /clipboard/);

  await rm(normal);
  assert.match(await inspect(['/', enter, 'p', esc, esc, esc], ['normal']), /Original file unavailable/);
  await blocked('/skill:normal');
  settings.skillOverrides.manual = 'off';
  settings.skillOverrides['anthropic-skills:pdf'] = 'off';
  await save();
  await session.reload();
  await blocked('/skill:manual');
  await blocked('/skill:pdf');
  await blocked('/skill:anthropic-skills:pdf');
  assert.equal(notices.length, 10);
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
