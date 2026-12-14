#!/usr/bin/env node
// 바뀐 파일만, 띄워 둔 ESLint로 lint한다(ADR 0027). 편집 루프용이다 — 바뀐 파일의 타입이 바꾼 다른 파일의 위반은 보지 못하므로
// 관문(pre-push·CI)은 전체 lint로 둔다.
//
//   lint-guardrails-changed                    git이 보는 바뀐 파일을 lint한다. 서버가 없으면 띄운다
//   lint-guardrails-changed --max-warnings 0   경고도 실패로 센다(기본은 오류만)
//   lint-guardrails-changed --restart          서버를 새로 띄워 lint한다
//   lint-guardrails-changed --stop             서버를 끈다
//
// 서버는 저장소마다 하나이고 30분 동안 요청이 없으면 꺼진다. 설정 입력(configInputs)이나 HEAD가 서버가 뜬 때와 다르면 다시 띄운다.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const LINTABLE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CONFIG_FILE =
  /(?:^|\/)(?:tsconfig[^/]*\.json|package\.json|pnpm-lock\.yaml)$/;
const ESLINT_CONFIG = /(?:^|\/)eslint\.config\.[cm]?[jt]s$/;
const RULES_FOLDER = /(?:^|\/)eslint\//;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
const RESOLVE_SUFFIXES = [
  '',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.mts',
  '/index.js',
];
const IDLE_MS = 30 * 60 * 1000;
const START_WAIT_MS = 60_000;

/** `git status --porcelain=v1 -z`의 출력에서 lint할 파일(저장소 루트 기준 경로)을 고른다. 지운 파일과 옮기기 전 이름은 뺀다 */
export function changedFilesFrom(statusZ: string): string[] {
  const entries = statusZ.split('\0');
  const files: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] ?? '';
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    if (status.startsWith('R') || status.startsWith('C')) index += 1;
    if (status.includes('D')) continue;
    const file = entry.slice(3);
    if (LINTABLE.test(file)) files.push(file);
  }
  return files;
}

function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@')
    ? parts.slice(0, 2).join('/')
    : (parts[0] ?? specifier);
}

/**
 * 바뀌면 lint 결과가 달라질 수 있는 파일(저장소 루트 기준 경로) — tsconfig·package.json·lockfile, `eslint/` 폴더, 그리고
 * `eslint.config.*`에서 import를 따라가 닿는 저장소 안의 파일. 워크스페이스 패키지에 닿으면 그 패키지의 테스트가 아닌 소스 전부다
 */
export function configInputs(
  files: readonly string[],
  read: (file: string) => string,
): string[] {
  const tracked = new Set(files);
  const packageDirs = new Map<string, string>();
  for (const file of files) {
    if (path.posix.basename(file) !== 'package.json') continue;
    const value = parsed(read(file));
    if (
      typeof value === 'object' &&
      value !== null &&
      'name' in value &&
      typeof value.name === 'string'
    ) {
      packageDirs.set(value.name, path.posix.dirname(file));
    }
  }
  const inputs = new Set(
    files.filter(file => CONFIG_FILE.test(file) || RULES_FOLDER.test(file)),
  );
  const queue = files.filter(
    file =>
      ESLINT_CONFIG.test(file) ||
      (RULES_FOLDER.test(file) && LINTABLE.test(file)),
  );
  const seen = new Set<string>();
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    inputs.add(file);
    for (const match of read(file).matchAll(SPECIFIER)) {
      const specifier = match[1] ?? '';
      if (specifier.startsWith('.')) {
        const base = path.posix.join(path.posix.dirname(file), specifier);
        const found = RESOLVE_SUFFIXES.map(suffix => base + suffix).find(
          candidate => tracked.has(candidate),
        );
        if (found !== undefined) queue.push(found);
        continue;
      }
      const dir = packageDirs.get(packageNameOf(specifier));
      if (dir === undefined) continue;
      for (const source of files) {
        const inside = dir === '.' || source.startsWith(`${dir}/`);
        if (inside && LINTABLE.test(source) && !TEST_FILE.test(source))
          queue.push(source);
      }
    }
  }
  return [...inputs].sort();
}

export function socketPathFor(root: string): string {
  const user = process.getuid?.() ?? 0;
  const id = createHash('sha256')
    .update(`${String(user)}:${root}`)
    .digest('hex')
    .slice(0, 16);
  if (process.platform === 'win32') return `\\\\.\\pipe\\lint-guardrails-${id}`;
  return path.join(
    process.env['XDG_RUNTIME_DIR'] ?? tmpdir(),
    `lint-guardrails-${id}.sock`,
  );
}

type Request =
  { type: 'ping' } | { type: 'stop' } | { type: 'lint'; files: string[] };

interface Reply {
  state: string;
  errors: number;
  warnings: number;
  text: string;
}

function parsed(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

function requestOf(line: string): Request | undefined {
  const value = parsed(line);
  if (typeof value !== 'object' || value === null || !('type' in value))
    return undefined;
  if (value.type === 'ping') return { type: 'ping' };
  if (value.type === 'stop') return { type: 'stop' };
  if (
    value.type !== 'lint' ||
    !('files' in value) ||
    !Array.isArray(value.files)
  )
    return undefined;
  const items: unknown[] = value.files;
  return {
    type: 'lint',
    files: items.flatMap(item => (typeof item === 'string' ? [item] : [])),
  };
}

function replyOf(line: string): Reply | undefined {
  const value = parsed(line);
  if (typeof value !== 'object' || value === null) return undefined;
  if (
    !('state' in value) ||
    !('errors' in value) ||
    !('warnings' in value) ||
    !('text' in value)
  ) {
    return undefined;
  }
  const { state, errors, warnings, text } = value;
  if (
    typeof state !== 'string' ||
    typeof errors !== 'number' ||
    typeof warnings !== 'number'
  ) {
    return undefined;
  }
  if (typeof text !== 'string') return undefined;
  return { state, errors, warnings, text };
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

/** 서버가 그대로 써도 되는 상태 — HEAD와 설정 입력의 목록·수정 시각. 하나라도 다르면 서버를 다시 띄운다 */
function stateOf(root: string): string {
  const files = git(root, [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ])
    .split('\0')
    .filter(file => file !== '' && existsSync(path.join(root, file)));
  const lines = configInputs(files, file =>
    readFileSync(path.join(root, file), 'utf8'),
  ).map(file => `${file}:${String(statSync(path.join(root, file)).mtimeMs)}`);
  const head = execFileSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  return createHash('sha256')
    .update([head, ...lines].join('\n'))
    .digest('hex');
}

function ask(socketPath: string, request: Request): Promise<Reply | undefined> {
  return new Promise(resolve => {
    const socket = createConnection(socketPath);
    let buffer = '';
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', chunk => {
      buffer += chunk.toString();
    });
    socket.on('end', () => resolve(replyOf(buffer)));
    socket.on('error', () => resolve(undefined));
  });
}

async function serve(
  root: string,
  socketPath: string,
  state: string,
): Promise<void> {
  // 오래 사는 프로세스다 — typescript-eslint가 한 번만 도는 실행으로 보면 바뀐 파일을 디스크의 옛 Program으로 읽는다
  process.env['TSESTREE_SINGLE_RUN'] = 'false';
  if ((await ask(socketPath, { type: 'ping' })) !== undefined) return;
  const eslint = new ESLint({ cwd: root });
  const formatter = await eslint.loadFormatter('stylish');
  let lastUse = Date.now();
  let queue = Promise.resolve();
  let lintedBefore = new Set<string>();

  async function lint(files: string[]): Promise<Reply> {
    const kept: string[] = [];
    for (const file of files) {
      if (!(await eslint.isPathIgnored(file))) kept.push(file);
    }
    // project service는 한 번 연 파일을 그때 내용으로 들고 있다. 먼저 한 번 돌려 지금 바뀐 파일과 지난번에 본 파일(되돌린 것
    // 포함)을 모두 지금 내용으로 다시 연 뒤 결과는 두 번째에서 낸다 — 한 번만 돌리면 A가 B의 한 단계 전 타입을 본다
    const reopen = [...new Set([...kept, ...lintedBefore])].filter(file =>
      existsSync(file),
    );
    lintedBefore = new Set(kept);
    if (kept.length === 0) return { state, errors: 0, warnings: 0, text: '' };
    if (reopen.length > 1) await eslint.lintFiles(reopen);
    const results = await eslint.lintFiles(kept);
    return {
      state,
      errors: results.reduce((sum, result) => sum + result.errorCount, 0),
      warnings: results.reduce((sum, result) => sum + result.warningCount, 0),
      text: await formatter.format(results),
    };
  }

  if (process.platform !== 'win32' && existsSync(socketPath))
    unlinkSync(socketPath);
  const server = createServer(socket => {
    let buffer = '';
    socket.on('error', () => undefined);
    socket.on('data', chunk => {
      buffer += chunk.toString();
      if (!buffer.endsWith('\n')) return;
      const request = requestOf(buffer);
      lastUse = Date.now();
      queue = queue.then(async () => {
        if (request?.type === 'stop') {
          socket.end(
            `${JSON.stringify({ state, errors: 0, warnings: 0, text: '' })}\n`,
          );
          server.close();
          return;
        }
        const reply =
          request?.type === 'lint'
            ? await lint(request.files).catch((error: unknown) => ({
                state,
                errors: 1,
                warnings: 0,
                text: String(error),
              }))
            : { state, errors: 0, warnings: 0, text: '' };
        socket.end(`${JSON.stringify(reply)}\n`);
      });
    });
  });
  server.on('error', () => server.close());
  server.listen(socketPath);
  setInterval(() => {
    if (Date.now() - lastUse > IDLE_MS) server.close();
  }, 60_000).unref();
  await new Promise<void>(resolve => server.on('close', resolve));
}

async function startServer(
  root: string,
  socketPath: string,
  state: string,
): Promise<void> {
  spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), '--serve', root, socketPath, state],
    {
      cwd: root,
      detached: true,
      stdio: 'ignore',
    },
  ).unref();
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    if ((await ask(socketPath, { type: 'ping' }))?.state === state) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(
    `lint 서버가 ${String(START_WAIT_MS / 1000)}초 안에 뜨지 않았다`,
  );
}

async function stopServer(socketPath: string): Promise<void> {
  await ask(socketPath, { type: 'stop' });
  const deadline = Date.now() + START_WAIT_MS;
  while (
    Date.now() < deadline &&
    (await ask(socketPath, { type: 'ping' })) !== undefined
  ) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

function maxWarningsOf(args: string[]): number {
  const index = args.indexOf('--max-warnings');
  const value = index === -1 ? Number.NaN : Number(args[index + 1]);
  return Number.isNaN(value) ? Number.POSITIVE_INFINITY : value;
}

async function main(args: string[]): Promise<number> {
  if (args[0] === '--serve') {
    await serve(
      args[1] ?? process.cwd(),
      args[2] ?? socketPathFor(process.cwd()),
      args[3] ?? '',
    );
    return 0;
  }
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const socketPath = socketPathFor(root);
  if (args.includes('--stop')) {
    await stopServer(socketPath);
    return 0;
  }
  const files = changedFilesFrom(
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
  );
  if (files.length === 0) {
    process.stdout.write('바뀐 파일이 없다\n');
    return 0;
  }
  const state = stateOf(root);
  const running = await ask(socketPath, { type: 'ping' });
  if (
    running === undefined ||
    running.state !== state ||
    args.includes('--restart')
  ) {
    if (running !== undefined) await stopServer(socketPath);
    await startServer(root, socketPath, state);
  }
  const reply = await ask(socketPath, {
    type: 'lint',
    files: files.map(file => path.join(root, file)),
  });
  if (reply === undefined) throw new Error('lint 서버가 답하지 않았다');
  process.stdout.write(reply.text);
  process.stdout.write(
    `바뀐 파일 ${String(files.length)}개를 lint했다 — 오류 ${String(reply.errors)}건, 경고 ${String(reply.warnings)}건\n`,
  );
  return reply.errors > 0 || reply.warnings > maxWarningsOf(args) ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
