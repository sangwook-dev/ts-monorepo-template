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
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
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
const TSCONFIG = /(?:^|\/)tsconfig[^/]*\.json$/;
const EXTENDS = /"extends"\s*:\s*(\[[^\]]*\]|"[^"]*")/;
const PING_TIMEOUT_MS = 5_000;
const LINT_TIMEOUT_MS = 10 * 60 * 1000;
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

/** `git status --porcelain=v1 -z`에서 사라진 lint 대상 — 지운 파일(스테이징 여부와 상관없이)과 옮기기 전 이름 */
export function goneFilesFrom(statusZ: string): string[] {
  const entries = statusZ.split('\0');
  const gone: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] ?? '';
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    if (status.startsWith('R') || status.startsWith('C')) {
      index += 1;
      const before = entries[index] ?? '';
      if (status.startsWith('R') && LINTABLE.test(before)) gone.push(before);
    }
    if (status.includes('D') && LINTABLE.test(entry.slice(3)))
      gone.push(entry.slice(3));
  }
  return gone;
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
  // tsconfig의 extends를 따라간다 — 프리셋(`base.json` 같은)의 컴파일러 옵션도 타입 정보 규칙의 결과를 바꾼다
  const tsconfigs = files.filter(file => TSCONFIG.test(file));
  for (
    let file = tsconfigs.shift();
    file !== undefined;
    file = tsconfigs.shift()
  ) {
    for (const specifier of extendsOf(read(file))) {
      const target = specifier.startsWith('.')
        ? path.posix.join(path.posix.dirname(file), specifier)
        : packageFileOf(specifier, packageDirs);
      const found = [target, `${target}.json`].find(candidate =>
        tracked.has(candidate),
      );
      if (found !== undefined && !inputs.has(found)) {
        inputs.add(found);
        tsconfigs.push(found);
      }
    }
  }
  return [...inputs].sort();
}

/** tsconfig(주석이 든 JSON)의 extends 값 — 문자열 하나든 배열이든 */
function extendsOf(text: string): string[] {
  const match = EXTENDS.exec(text);
  if (match === null) return [];
  return [...(match[1] ?? '').matchAll(/"([^"]+)"/g)].map(
    found => found[1] ?? '',
  );
}

/** `@scope/name/file.json`·`name/file.json`을 워크스페이스 패키지 안의 경로로 */
function packageFileOf(
  specifier: string,
  packageDirs: ReadonlyMap<string, string>,
): string {
  const name = packageNameOf(specifier);
  const dir = packageDirs.get(name);
  const rest = specifier.slice(name.length).replace(/^\//, '');
  return dir === undefined
    ? specifier
    : path.posix.join(dir, rest === '' ? 'tsconfig.json' : rest);
}

export function socketPathFor(root: string): string {
  const user = process.getuid?.() ?? 0;
  const id = createHash('sha256')
    .update(`${String(user)}:${root}`)
    .digest('hex')
    .slice(0, 16);
  if (process.platform === 'win32') return `\\\\.\\pipe\\lint-guardrails-${id}`;
  // 남이 같은 이름으로 먼저 만든 소켓에 붙지 않게, 나만 쓰는 폴더(0700)에 둔다
  return path.join(
    process.env['XDG_RUNTIME_DIR'] ?? tmpdir(),
    `lint-guardrails-${String(user)}`,
    `${id}.sock`,
  );
}

/** 소켓 폴더를 만들고, 내 것이 아니거나 남이 쓸 수 있으면 멈춘다 */
function ensurePrivateDir(socketPath: string): void {
  if (process.platform === 'win32') return;
  const dir = path.dirname(socketPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  const user = process.getuid?.();
  if (
    !info.isDirectory() ||
    (user !== undefined && info.uid !== user) ||
    (info.mode & 0o077) !== 0
  ) {
    throw new Error(`소켓 폴더가 나만 쓰는 폴더가 아니다: ${dir}`);
  }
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

/** 커밋이 아직 없으면 빈 문자열 */
function headOf(root: string): string {
  try {
    return git(root, ['rev-parse', '-q', '--verify', 'HEAD']).trim();
  } catch {
    return '';
  }
}

/** 서버가 그대로 써도 되는 상태 — HEAD, 지운 파일, 설정 입력의 목록·수정 시각. 하나라도 다르면 서버를 다시 띄운다 */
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
  const head = headOf(root);
  // 지운 파일은 다시 열 수 없어 project service에 지우기 전 내용으로 남는다 — 지운 파일이 달라지면 서버를 다시 띄운다
  const deleted = goneFilesFrom(
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no']),
  ).map(file => `deleted:${file}`);
  return createHash('sha256')
    .update([head, ...deleted, ...lines].join('\n'))
    .digest('hex');
}

/** 서버에 묻는다. 답이 없으면(멈춘 서버) 기다리지 않고 undefined — lint는 길게, ping·stop은 짧게 기다린다 */
function ask(socketPath: string, request: Request): Promise<Reply | undefined> {
  const timeoutMs = request.type === 'lint' ? LINT_TIMEOUT_MS : PING_TIMEOUT_MS;
  return new Promise(resolve => {
    const socket = createConnection(socketPath);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, timeoutMs);
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', chunk => {
      buffer += chunk.toString();
    });
    socket.on('end', () => {
      clearTimeout(timer);
      resolve(replyOf(buffer));
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

/**
 * 소켓에 붙을 수 없는지(죽은 소켓) — 답이 늦은 것은 살아 있는 것으로 본다. lint의 parse·규칙은 동기라 그동안 서버는 ping에도
 * 답하지 못한다
 */
function refused(socketPath: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection(socketPath);
    socket.on('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code === 'ECONNREFUSED' || error.code === 'ENOENT');
    });
  });
}

/** 소켓을 연다. 이미 있으면 살아 있는 서버의 것인지 묻고, 죽은 소켓일 때만 지우고 한 번 더 연다 */
async function listenOnce(
  server: Server,
  socketPath: string,
): Promise<boolean> {
  const tryListen = () =>
    new Promise<NodeJS.ErrnoException | undefined>(resolve => {
      server.once('error', resolve);
      server.listen(socketPath, () => {
        server.off('error', resolve);
        resolve(undefined);
      });
    });
  const first = await tryListen();
  if (first === undefined) return true;
  if (first.code !== 'EADDRINUSE' || !(await refused(socketPath))) return false;
  unlinkSync(socketPath);
  return (await tryListen()) === undefined;
}

async function serve(
  root: string,
  socketPath: string,
  state: string,
): Promise<void> {
  // 오래 사는 프로세스다 — typescript-eslint가 한 번만 도는 실행으로 보면 바뀐 파일을 디스크의 옛 Program으로 읽는다
  process.env['TSESTREE_SINGLE_RUN'] = 'false';
  let lastUse = Date.now();
  let queue = Promise.resolve();
  let lintedBefore = new Set<string>();
  // ESLint는 소켓을 연 뒤에 만든다 — 확인과 열기 사이가 짧아야 둘이 동시에 떠도 하나만 남는다
  let ready:
    Promise<{ eslint: ESLint; formatter: ESLint.LoadedFormatter }> | undefined;
  function tools() {
    ready ??= (async () => {
      const eslint = new ESLint({ cwd: root });
      return { eslint, formatter: await eslint.loadFormatter('stylish') };
    })();
    return ready;
  }

  async function lint(files: string[]): Promise<Reply> {
    const { eslint, formatter } = await tools();
    const kept: string[] = [];
    for (const file of files) {
      if (!(await eslint.isPathIgnored(file))) kept.push(file);
    }
    // 아무것도 다시 열지 않으면 지난번에 연 파일 목록을 그대로 둔다 — 다음 실행에서 지금 내용으로 다시 연다
    if (kept.length === 0) return { state, errors: 0, warnings: 0, text: '' };
    // project service는 한 번 연 파일을 그때 내용으로 들고 있다. 먼저 한 번 돌려 지금 바뀐 파일과 지난번에 본 파일(되돌린 것
    // 포함)을 모두 지금 내용으로 다시 연 뒤 결과는 두 번째에서 낸다 — 한 번만 돌리면 A가 B의 한 단계 전 타입을 본다
    const reopen = [...new Set([...kept, ...lintedBefore])].filter(file =>
      existsSync(file),
    );
    if (reopen.length > 1) await eslint.lintFiles(reopen);
    const results = await eslint.lintFiles(kept);
    lintedBefore = new Set(kept);
    return {
      state,
      errors: results.reduce((sum, result) => sum + result.errorCount, 0),
      warnings: results.reduce((sum, result) => sum + result.warningCount, 0),
      text: await formatter.format(results),
    };
  }

  const server = createServer(socket => {
    let buffer = '';
    socket.on('error', () => undefined);
    socket.on('data', chunk => {
      buffer += chunk.toString();
      if (!buffer.endsWith('\n')) return;
      const request = requestOf(buffer);
      lastUse = Date.now();
      // ping은 줄을 서지 않고 바로 답한다 — lint 뒤에 서면 살아 있는 서버가 죽은 것으로 보여 하나 더 뜬다
      if (request?.type === 'ping') {
        // 지난번에 연 파일이 사라졌으면(git이 모르는 새 파일을 지우거나 옮긴 것) 다른 상태라고 답한다 — project service는
        // 프로세스에 하나라 연 파일을 닫을 길이 없으니, 클라이언트가 서버를 새로 띄운다
        const gone = [...lintedBefore].some(file => !existsSync(file));
        socket.end(
          `${JSON.stringify({ state: gone ? `${state}:gone` : state, errors: 0, warnings: 0, text: '' })}\n`,
        );
        return;
      }
      // stop도 줄을 서지 않는다 — 새 연결만 막고 소켓을 내려놓아 다음 서버가 바로 뜨게 한다. 도는 lint는 끝까지 답한다
      if (request?.type === 'stop') {
        socket.end(
          `${JSON.stringify({ state, errors: 0, warnings: 0, text: '' })}\n`,
        );
        server.close();
        return;
      }
      queue = queue.then(async () => {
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
  if (!(await listenOnce(server, socketPath))) return;
  server.on('error', () => server.close());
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

const FLAGS = new Set(['--restart', '--stop']);

/**
 * 명령줄을 읽는다 — `--max-warnings <n>`·`--max-warnings=<n>`(ESLint처럼 음수는 제한 없음), `--restart`, `--stop`.
 * 모르는 인자는 오류 문장을 돌려준다
 */
export function optionsOf(
  args: readonly string[],
): { maxWarnings: number; flags: string[] } | string {
  let maxWarnings = Number.POSITIVE_INFINITY;
  const flags: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (FLAGS.has(arg)) {
      flags.push(arg);
      continue;
    }
    const prefix = '--max-warnings=';
    if (arg !== '--max-warnings' && !arg.startsWith(prefix))
      return `모르는 인자: ${arg}`;
    let raw: string | undefined;
    if (arg === '--max-warnings') {
      index += 1;
      raw = args[index];
    } else {
      raw = arg.slice(prefix.length);
    }
    const value = Number(raw);
    if (raw === undefined || raw.trim() === '' || !Number.isInteger(value)) {
      return `--max-warnings에는 정수를 준다: ${String(raw)}`;
    }
    maxWarnings = value < 0 ? Number.POSITIVE_INFINITY : value;
  }
  return { maxWarnings, flags };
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
  const options = optionsOf(args);
  if (typeof options === 'string') {
    process.stderr.write(`${options}\n`);
    return 2;
  }
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const socketPath = socketPathFor(root);
  ensurePrivateDir(socketPath);
  if (options.flags.includes('--stop')) {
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
    options.flags.includes('--restart')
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
  return reply.errors > 0 || reply.warnings > options.maxWarnings ? 1 : 0;
}

// 이 파일을 직접 실행했을 때만 돈다(테스트가 import할 때는 돌지 않는다). import.meta.main이 없는 Node에서도 같게 판정한다
const invoked = process.argv[1];
if (
  invoked !== undefined &&
  realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main(process.argv.slice(2));
}
