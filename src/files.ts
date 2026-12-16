import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function component(name: unknown): name is string {
  return typeof name === 'string' && !name.startsWith('.') && /^[^\s/\\:\x00-\x1f]+$/u.test(name);
}

export async function stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// Check each component below the selected root, not just the final file.
export async function directory(base: string, ...parts: string[]) {
  let path = base;
  for (const part of parts) {
    path = join(path, part);
    const info = await stat(path);
    if (!info) return undefined;
    if (!info.isDirectory()) throw new Error(`Not a plain directory: ${path}`);
  }
  return path;
}

export async function folders(root: string) {
  const entries = await readdir(root, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory() && component(entry.name)).map(entry => entry.name).sort();
}

export async function text(path: string) {
  const info = await stat(path);
  if (!info) return undefined;
  if (!info.isFile()) throw new Error(`Not a plain file: ${path}`);
  return readFile(path, 'utf8');
}

export async function json(path: string) {
  const content = await text(path);
  if (content === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(content);
    if (record(parsed)) return parsed;
  } catch { /* Never echo settings content in diagnostics. */ }
  throw new Error(`Invalid JSON object: ${path}`);
}
