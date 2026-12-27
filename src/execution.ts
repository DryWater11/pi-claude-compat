import { constants, lstat, open, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hasShellExpansion, parseSkill, type Candidate } from './discovery.ts';

// Group words only. Operators, command substitutions and variables are data.
function splitArgs(args: string): string[] {
  const words: string[] = [];
  let word = '';
  let started = false;
  let quote = '';
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (!quote && /\s/.test(ch)) {
      if (started) words.push(word);
      started = false;
      word = '';
      continue;
    }
    started = true;
    if (ch === quote) quote = '';
    else if (!quote && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === '\\' && quote !== "'" && i + 1 < args.length && (!quote || /["\\$`]/.test(args[i + 1]))) {
      word += args[++i];
    } else word += ch;
  }
  if (quote) throw new Error('Unclosed quote in skill arguments');
  if (started) words.push(word);
  return words;
}

function render(body: string, dir: string, args: string, names: unknown) {
  const declared = typeof names === 'string' ? names.trim().split(/\s+/) : Array.isArray(names) ? names : [];
  let words: string[] | undefined;
  let received = false;
  // One pass over the original Markdown: never interpret inserted paths or values.
  const placeholders = /\$\{CLAUDE_SKILL_DIR\}|(?:(?<!\\)\\)?\$(?:ARGUMENTS\[(\d+)\]|(\d+)|(ARGUMENTS\b|[\w-]+))/g;
  const rendered = body.replace(placeholders,
    (token, indexed, short, name) => {
      if (token === '${CLAUDE_SKILL_DIR}') return dir;
      const whole = name === 'ARGUMENTS';
      const index = name ? declared.indexOf(name) : Number(indexed ?? short);
      if (!whole && index < 0) return token;
      if (token.startsWith('\\')) return token.slice(1);
      const value = whole ? args : (words ??= splitArgs(args))[index];
      if (value === undefined) return name ? '' : token;
      received = true;
      return value;
    });
  return args && !received ? `${rendered}\n\nARGUMENTS: ${args}` : rendered;
}

/** Read the original as data. Preview must not substitute arguments or expand commands. */
export async function readOriginal(candidate: Candidate): Promise<string> {
  const file = resolve(candidate.file);
  if (await realpath(file) !== file) throw new Error('Skill path contains a symlink; reload skills');
  const expected = await lstat(file);
  if (!expected.isFile()) throw new Error('Not a plain skill file');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let content: string;
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino || await realpath(file) !== file) {
      throw new Error('Skill path changed during loading; reload skills');
    }
    content = await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
  return content;
}

/** Load an already policy-approved candidate, not a route or a cached body. */
export async function loadSkill(candidate: Candidate, args: string): Promise<string> {
  const content = await readOriginal(candidate);
  let parsed;
  try {
    parsed = parseSkill(content);
  } catch {
    throw new Error('Malformed skill frontmatter; reload skills');
  }
  const { metadata, body } = parsed;
  if (!isDeepStrictEqual(metadata, candidate.metadata)) throw new Error('Skill metadata changed; reload skills');
  if (!body.trim()) throw new Error('Empty skill instructions');
  if (candidate.shellExpansion || hasShellExpansion(body)) throw new Error('Embedded shell expansion is unsupported');
  const dir = dirname(resolve(candidate.file));
  return `Resolve relative paths in this skill from its original directory: ${JSON.stringify(dir)}\n\n${render(body, dir, args, metadata.arguments)}`;
}
