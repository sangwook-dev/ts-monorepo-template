import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { changedFilesFrom, isConfigInput } from 'lint-guardrails/changed';

vi.setConfig({ testTimeout: 60_000 });

const CHANGED = path.join(import.meta.dirname, 'changed.mts');

describe('changedFilesFrom', () => {
  it('고친 파일·새 파일·옮긴 뒤의 이름만 고르고, 지운 파일·옮기기 전 이름·lint하지 않는 파일은 뺀다', () => {
    const status = [
      ' M src/a.ts',
      '?? src/new file.tsx',
      'R  src/moved.mts',
      'src/old.mts',
      ' D src/gone.ts',
      'D  src/staged-gone.ts',
      'AD src/added-then-gone.ts',
      '?? README.md',
      'M  eslint.config.mjs',
      '',
    ].join('\0');
    expect(changedFilesFrom(status)).toEqual([
      'src/a.ts',
      'src/new file.tsx',
      'src/moved.mts',
      'eslint.config.mjs',
    ]);
  });

  it('바뀐 것이 없으면 빈 목록', () => {
    expect(changedFilesFrom('')).toEqual([]);
  });
});

describe('isConfigInput', () => {
  it.each([
    'eslint.config.mts',
    'packages/a/eslint.config.js',
    'tsconfig.json',
    'packages/a/tsconfig.build.json',
    'package.json',
    'pnpm-lock.yaml',
    'eslint/codeRules.ts',
  ])('%s는 설정 입력이다', file => {
    expect(isConfigInput(file)).toBe(true);
  });

  it.each([
    'src/index.ts',
    'src/eslint.ts',
    'docs/tsconfig.md',
    'mypackage.json.ts',
  ])('%s는 설정 입력이 아니다', file => {
    expect(isConfigInput(file)).toBe(false);
  });
});

describe('lint-guardrails-changed', () => {
  let repo = '';

  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [CHANGED, ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
    return { status: result.status, output: result.stdout + result.stderr };
  }

  function setRule(level: 'error' | 'off') {
    writeFileSync(
      path.join(repo, 'eslint.config.mjs'),
      `export default [{ ignores: ['gen/**'] }, { rules: { 'no-var': '${level}' } }];\n`,
    );
  }

  beforeAll(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'lint-changed-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(path.join(repo, 'package.json'), '{ "type": "module" }\n');
    setRule('error');
    writeFileSync(path.join(repo, 'clean.js'), 'export const a = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        'commit',
        '-qm',
        'init',
      ],
      { cwd: repo },
    );
  });

  afterAll(() => {
    run('--stop');
    rmSync(repo, { recursive: true, force: true });
  });

  it('바뀐 파일의 위반을 잡고, 고치면 통과한다', () => {
    expect(run()).toMatchObject({ status: 0 });
    writeFileSync(path.join(repo, 'bad.js'), 'var b = 1;\nexport { b };\n');
    const found = run();
    expect(found.status).toBe(1);
    expect(found.output).toContain('no-var');
    writeFileSync(path.join(repo, 'bad.js'), 'const b = 1;\nexport { b };\n');
    expect(run()).toMatchObject({ status: 0 });
  });

  it('설정이 무시하는 파일은 바뀌어도 문제로 세지 않는다', () => {
    mkdirSync(path.join(repo, 'gen'), { recursive: true });
    writeFileSync(
      path.join(repo, 'gen', 'out.js'),
      'var g = 1;\nexport { g };\n',
    );
    expect(run()).toMatchObject({ status: 0 });
    rmSync(path.join(repo, 'gen'), { recursive: true });
  });

  it('바뀌지 않은 파일은 보지 않는다', () => {
    writeFileSync(path.join(repo, 'clean.js'), 'export const a = 1;\n');
    expect(run().output).toContain('바뀐 파일 1개');
  });

  it('서버가 뜬 뒤 설정이 바뀌면 서버를 다시 띄워 새 설정으로 본다', () => {
    writeFileSync(path.join(repo, 'bad.js'), 'var b = 1;\nexport { b };\n');
    expect(run()).toMatchObject({ status: 1 });
    setRule('off');
    const later = new Date(Date.now() + 2_000);
    utimesSync(path.join(repo, 'eslint.config.mjs'), later, later);
    expect(run()).toMatchObject({ status: 0 });
  });
});
