import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseSkill, type Candidate } from '../src/discovery.ts';
import { loadSkill } from '../src/execution.ts';

async function fixture(t: TestContext, content: string) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'cf-execution-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'original $0');
  await mkdir(dir);
  const file = join(dir, 'SKILL.md');
  await writeFile(file, content);
  const candidate: Candidate = {
    file, name: 'sample', origin: { kind: 'personal' }, metadata: parseSkill(content).metadata, shellExpansion: false,
  };
  return { candidate, dir, file };
}

test('reads the latest body in place, strips metadata and anchors relative paths', async t => {
  const header = '---\ndescription: private\nallowed-tools: Bash\n---\n';
  const { candidate, dir, file } = await fixture(t, header + 'old');
  const current = header + 'See ./guide.md and ${CLAUDE_SKILL_DIR}/notes.';
  await writeFile(file, current);
  const result = await loadSkill(candidate, 'new');
  assert.ok(result.startsWith(`Resolve relative paths in this skill from its original directory: ${JSON.stringify(dir)}\n\n`));
  assert.ok(result.endsWith(`See ./guide.md and ${dir}/notes.\n\nARGUMENTS: new`));
  assert.doesNotMatch(result, /private|Bash|old/);
  assert.equal(await readFile(file, 'utf8'), current);
});

test('raw arguments stay verbatim; both zero-based forms handle quoted and escaped words', async t => {
  const { candidate } = await fixture(t, '$ARGUMENTS\n$0|$ARGUMENTS[1]|$2|$3|$4|$5|$ARGUMENTS[6]');
  const args = String.raw`"hello world" 'two words' "" a\ b pre"fix" "say \"hi\""`;
  assert.ok((await loadSkill(candidate, args)).endsWith(`${args}\nhello world|two words||a b|prefix|say "hi"|$ARGUMENTS[6]`));
  await assert.rejects(loadSkill(candidate, '"unfinished'), /quote/);
});

test('missing indexes remain literal and only unused arguments are appended', async t => {
  const { candidate } = await fixture(t, '$10 $ARGUMENTS[10]');
  assert.ok((await loadSkill(candidate, 'one')).endsWith('$10 $ARGUMENTS[10]\n\nARGUMENTS: one'));
  assert.ok((await loadSkill(candidate, '')).endsWith('$10 $ARGUMENTS[10]'));
  assert.ok((await loadSkill(candidate, '0 1 2 3 4 5 6 7 8 9 ten')).endsWith('ten ten'));
});

test('declared positions and escaped placeholders do not expand recursively', async t => {
  const { candidate } = await fixture(t, '---\narguments: [first, second, missing]\n---\n' +
    String.raw`$first|$second|$missing|\$1|\\$1|\$ARGUMENTS[0]|\$unknown|$0`);
  const literal = '$1 $ARGUMENTS ${CLAUDE_SKILL_DIR} $(echo data) $&';
  assert.ok((await loadSkill(candidate, `'${literal}' two`)).endsWith(
    `${literal}|two||$1|\\\\two|$ARGUMENTS[0]|\\$unknown|${literal}`));
});

test('rejects stale nested metadata, malformed, empty and missing files', async t => {
  const { candidate, file } = await fixture(t, '---\nextra: [one]\n---\nbody');
  await writeFile(file, '---\nextra: [two]\n---\nbody');
  await assert.rejects(loadSkill(candidate, ''), /metadata changed/);
  await writeFile(file, '---\nextra: [');
  await assert.rejects(loadSkill(candidate, ''), /Malformed/);
  await writeFile(file, '---\nextra: [one]\n---\n  ');
  await assert.rejects(loadSkill(candidate, ''), /Empty/);
  await rm(file);
  await assert.rejects(loadSkill(candidate, ''), /ENOENT/);
});

test('rejects a file symlink replacement even with identical contents', async t => {
  const { candidate, file } = await fixture(t, 'body');
  await rename(file, file + '.saved');
  try {
    await symlink(file + '.saved', file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    return t.skip('creating file symlinks needs Developer Mode or elevation on Windows');
  }
  await assert.rejects(loadSkill(candidate, ''), /symlink/);
});

test('rejects a directory symlink replacement even with identical contents', async t => {
  const { candidate, dir } = await fixture(t, 'body');
  await rename(dir, dir + '.saved');
  await symlink(dir + '.saved', dir, 'junction');
  await assert.rejects(loadSkill(candidate, ''), /symlink/);
});

test('rechecks inline and fenced shell injection without treating ordinary Markdown as dynamic', async t => {
  const { candidate, file } = await fixture(t, '```bash\necho example\n```');
  assert.ok((await loadSkill(candidate, '')).endsWith('```bash\necho example\n```'));
  // Claude Code only expands ! at the start of a line or after whitespace.
  for (const body of ['Unquoted, it gives `#VALUE!`.', 'KEY=!`echo example`']) {
    await writeFile(file, body);
    assert.ok((await loadSkill(candidate, '')).endsWith(body));
  }
  for (const body of ['Status: !`echo example`', '!`echo example`', 'Status:\n!`echo example`', 'Status:\t!`echo example`', 'Status:\n  ```!\necho example\n```']) {
    await writeFile(file, body);
    await assert.rejects(loadSkill(candidate, ''), /shell expansion/);
  }
});
