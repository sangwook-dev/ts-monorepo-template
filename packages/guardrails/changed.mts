#!/usr/bin/env node
// 바뀐 파일만, 띄워 둔 ESLint로 lint한다(ADR 0027). 편집 루프용이다 — 바뀐 파일의 타입이 바꾼 다른 파일의 위반은 보지 못하므로
// 관문(pre-push·CI)은 전체 lint로 둔다.
//
//   lint-guardrails-changed            git이 보는 바뀐 파일을 lint한다. 서버가 없으면 띄운다
//   lint-guardrails-changed --restart  서버를 새로 띄워 lint한다
//   lint-guardrails-changed --stop     서버를 끈다
//
// 서버는 저장소마다 하나이고 30분 동안 요청이 없으면 꺼진다. 설정 입력(isConfigInput)이 서버가 뜬 뒤에 바뀌면 다시 띄운다.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const LINTABLE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const CONFIG_INPUT =
  /(?:^|\/)(?:eslint\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|package\.json|pnpm-lock\.yaml)$|(?:^|\/)eslint\//;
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

/** 바뀌면 lint 결과가 달라질 수 있는 설정 파일인가 — ESLint·tsconfig 설정, 의존성, `eslint/` 폴더의 직접 만든 규칙 */
export function isConfigInput(file: string): boolean {
  return CONFIG_INPUT.test(file);
}

export function socketPathFor(root: string): string {
  const id = createHash('sha256').update(root).digest('hex').slice(0, 16);
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\lint-guardrails-${id}`
    : path.join(tmpdir(), `lint-guardrails-${id}.sock`);
}

type Request =
  { type: 'ping' } | { type: 'stop' } | { type: 'lint'; files: string[] };

interface Reply {
  startedAt: number;
  problems: number;
  text: string;
}

function requestOf(line: string): Request | undefined {
  const value: unknown = JSON.parse(line);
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
  const value: unknown = JSON.parse(line);
  if (typeof value !== 'object' || value === null) return undefined;
  if (!('startedAt' in value) || !('problems' in value) || !('text' in value))
    return undefined;
  const { startedAt, problems, text } = value;
  if (
    typeof startedAt !== 'number' ||
    typeof problems !== 'number' ||
    typeof text !== 'string'
  ) {
    return undefined;
  }
  return { startedAt, problems, text };
}

async function serve(root: string, socketPath: string): Promise<void> {
  // 오래 사는 프로세스다 — typescript-eslint가 한 번만 도는 실행으로 보면 바뀐 파일을 디스크의 옛 Program으로 읽는다
  process.env['TSESTREE_SINGLE_RUN'] = 'false';
  const eslint = new ESLint({ cwd: root });
  const formatter = await eslint.loadFormatter('stylish');
  const startedAt = Date.now();
  let lastUse = startedAt;
  let queue = Promise.resolve();

  async function lint(files: string[]): Promise<Reply> {
    const kept: string[] = [];
    for (const file of files) {
      if (!(await eslint.isPathIgnored(file))) kept.push(file);
    }
    if (kept.length === 0) return { startedAt, problems: 0, text: '' };
    const results = await eslint.lintFiles(kept);
    const problems = results.reduce(
      (sum, result) => sum + result.errorCount + result.warningCount,
      0,
    );
    return { startedAt, problems, text: await formatter.format(results) };
  }

  if (process.platform !== 'win32' && existsSync(socketPath))
    unlinkSync(socketPath);
  const server = createServer(socket => {
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString();
      if (!buffer.endsWith('\n')) return;
      const request = requestOf(buffer);
      lastUse = Date.now();
      queue = queue.then(async () => {
        if (request?.type === 'stop') {
          socket.end(
            `${JSON.stringify({ startedAt, problems: 0, text: '' })}\n`,
          );
          server.close();
          return;
        }
        const reply =
          request?.type === 'lint'
            ? await lint(request.files).catch((error: unknown) => ({
                startedAt,
                problems: 1,
                text: String(error),
              }))
            : { startedAt, problems: 0, text: '' };
        socket.end(`${JSON.stringify(reply)}\n`);
      });
    });
  });
  server.listen(socketPath);
  setInterval(() => {
    if (Date.now() - lastUse > IDLE_MS) server.close();
  }, 60_000).unref();
  await new Promise<void>(resolve => server.on('close', resolve));
}

function ask(socketPath: string, request: Request): Promise<Reply | undefined> {
  return new Promise(resolve => {
    const socket = createConnection(socketPath);
    let buffer = '';
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', chunk => {
      buffer += chunk.toString();
    });
    socket.on('end', () =>
      resolve(buffer === '' ? undefined : replyOf(buffer)),
    );
    socket.on('error', () => resolve(undefined));
  });
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function latestConfigChange(root: string): number {
  const files = git(root, [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ]).split('\0');
  let latest = 0;
  for (const file of files) {
    if (!isConfigInput(file)) continue;
    const full = path.join(root, file);
    if (existsSync(full)) latest = Math.max(latest, statSync(full).mtimeMs);
  }
  return latest;
}

async function startServer(root: string, socketPath: string): Promise<void> {
  spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), '--serve', root, socketPath],
    {
      cwd: root,
      detached: true,
      stdio: 'ignore',
    },
  ).unref();
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    if ((await ask(socketPath, { type: 'ping' })) !== undefined) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(
    `lint 서버가 ${String(START_WAIT_MS / 1000)}초 안에 뜨지 않았다`,
  );
}

async function main(args: string[]): Promise<number> {
  if (args[0] === '--serve') {
    await serve(
      args[1] ?? process.cwd(),
      args[2] ?? socketPathFor(process.cwd()),
    );
    return 0;
  }
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const socketPath = socketPathFor(root);
  const running = await ask(socketPath, { type: 'ping' });
  if (args.includes('--stop')) {
    if (running !== undefined) await ask(socketPath, { type: 'stop' });
    return 0;
  }
  if (
    running !== undefined &&
    (args.includes('--restart') || running.startedAt < latestConfigChange(root))
  ) {
    await ask(socketPath, { type: 'stop' });
    await startServer(root, socketPath);
  } else if (running === undefined) {
    await startServer(root, socketPath);
  }
  const files = changedFilesFrom(
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
  );
  const reply = await ask(socketPath, {
    type: 'lint',
    files: files.map(file => path.join(root, file)),
  });
  if (reply === undefined) throw new Error('lint 서버가 답하지 않았다');
  process.stdout.write(reply.text);
  process.stdout.write(
    `바뀐 파일 ${String(files.length)}개를 lint했다 — 문제 ${String(reply.problems)}건\n`,
  );
  return reply.problems > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
