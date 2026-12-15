import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  changedFilesFrom,
  goneFilesFrom,
  configInputs,
  optionsOf,
} from 'lint-guardrails/changed';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

vi.setConfig({ testTimeout: 90_000 });

const CHANGED = path.join(import.meta.dirname, 'changed.mts');

describe('changedFilesFrom', () => {
  it('고친 파일·새 파일·옮긴 뒤의 이름만 고르고, 지운 파일·옮기기 전 이름·lint하지 않는 파일은 뺀다', () => {
    const status = [
      ' M src/a.ts',
      '?? src/new file.tsx',
      'R  src/moved.mts',
      'src/old.mts',
      ' R src/worktree-moved.ts',
      'src/worktree-before.ts',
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
      'src/worktree-moved.ts',
      'eslint.config.mjs',
    ]);
  });

  it('바뀐 것이 없으면 빈 목록', () => {
    expect(changedFilesFrom('')).toEqual([]);
  });
});

describe('goneFilesFrom', () => {
  it('지운 파일(스테이징했든 안 했든)과 옮기기 전 이름을 고른다', () => {
    const status = [
      ' D src/a.ts',
      'D  src/b.ts',
      'R  src/new.ts',
      'src/old.ts',
      ' R src/moved.ts',
      'src/before.ts',
      ' M src/c.ts',
      'D  notes.md',
      '',
    ].join('\0');
    expect(goneFilesFrom(status)).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/old.ts',
      'src/before.ts',
    ]);
  });
});

describe('configInputs', () => {
  const tree: Record<string, string> = {
    'package.json': '{ "name": "root" }',
    'pnpm-lock.yaml': '',
    'tsconfig.json': '{}',
    'eslint.config.mts':
      "import { base } from 'shared-rules';\nimport { local } from './tools/lint.mts';\n",
    'tools/lint.mts': "export { deep } from './deep';\n",
    'tools/deep.ts': 'export const deep = 1;\n',
    'tools/unrelated.ts': 'export const x = 1;\n',
    'eslint/rules.ts': 'export const r = 1;\n',
    'packages/rules/package.json': '{ "name": "shared-rules" }',
    'packages/rules/index.mts': 'export const base = [];\n',
    'packages/rules/helper.mts': 'export const h = 1;\n',
    'packages/rules/index.test.mts': '',
    'packages/app/package.json': '{ "name": "app" }',
    'packages/app/src/main.ts': "import { base } from 'shared-rules';\n",
    'packages/presets/package.json': '{ "name": "@app/presets" }',
    'packages/presets/base.json': '{ "compilerOptions": {} }',
    'packages/presets/lib.json': '{\n  // 주석\n  "extends": "./base.json"\n}',
    'packages/presets/unused.json': '{}',
    'packages/app/tsconfig.json': '{ "extends": ["@app/presets/lib.json"] }',
  };
  const inputs = configInputs(Object.keys(tree), file => tree[file] ?? '');

  it('eslint.config에서 import를 따라가 닿는 파일, 워크스페이스 패키지의 소스, tsconfig와 그 extends가 닿는 프리셋, package.json·lockfile·eslint/는 설정 입력이다', () => {
    expect(inputs).toEqual(
      expect.arrayContaining([
        'eslint.config.mts',
        'tools/lint.mts',
        'tools/deep.ts',
        'packages/rules/index.mts',
        'packages/rules/helper.mts',
        'eslint/rules.ts',
        'tsconfig.json',
        'package.json',
        'pnpm-lock.yaml',
        'packages/app/package.json',
        'packages/presets/lib.json',
        'packages/presets/base.json',
      ]),
    );
  });

  it('설정이 닿지 않는 소스와 테스트는 설정 입력이 아니다', () => {
    expect(inputs).not.toContain('tools/unrelated.ts');
    expect(inputs).not.toContain('packages/rules/index.test.mts');
    expect(inputs).not.toContain('packages/app/src/main.ts');
    expect(inputs).not.toContain('packages/presets/unused.json');
  });
});

describe('optionsOf', () => {
  it('--max-warnings는 띄어 쓴 형식과 = 형식을 받고, 음수는 제한 없음이다', () => {
    expect(optionsOf(['--max-warnings', '0'])).toEqual({
      maxWarnings: 0,
      flags: [],
    });
    expect(optionsOf(['--max-warnings=3', '--restart'])).toEqual({
      maxWarnings: 3,
      flags: ['--restart'],
    });
    expect(optionsOf(['--max-warnings=-1'])).toEqual({
      maxWarnings: Number.POSITIVE_INFINITY,
      flags: [],
    });
  });

  it('값이 없거나 정수가 아니거나 모르는 인자면 오류 문장이다', () => {
    expect(optionsOf(['--max-warnings'])).toEqual(expect.any(String));
    expect(optionsOf(['--max-warnings=x'])).toEqual(expect.any(String));
    expect(optionsOf(['src/a.ts'])).toEqual(expect.any(String));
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

  function write(file: string, text: string) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  }

  function config(noVar: 'error' | 'warn' | 'off') {
    write(
      'eslint.config.mjs',
      [
        "import tseslint from 'typescript-eslint';",
        'export default [',
        "  { ignores: ['gen/**'] },",
        `  { rules: { 'no-var': '${noVar}' } },`,
        '  ...tseslint.configs.recommendedTypeChecked.map(c => ({ ...c, files: ["**/*.ts"] })),',
        '  {',
        "    files: ['**/*.ts'],",
        '    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },',
        '  },',
        '];',
        '',
      ].join('\n'),
    );
  }

  function touchLater(file: string) {
    const later = new Date(Date.now() + 5_000);
    utimesSync(path.join(repo, file), later, later);
  }

  const B_TYPED =
    'export function value(): { n: number } {\n  return { n: 1 };\n}\n';
  const B_ANY =
    'export function value(): ReturnType<typeof JSON.parse> {\n  return { n: 2 };\n}\n';
  const A =
    "import { value } from './b.ts';\n\nexport const n: number = value().n;\n";

  beforeAll(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'lint-changed-'));
    symlinkSync(
      path.join(import.meta.dirname, 'node_modules'),
      path.join(repo, 'node_modules'),
    );
    execFileSync('git', ['init', '-q'], { cwd: repo });
    write('.gitignore', 'node_modules\n');
    write('package.json', '{ "type": "module" }\n');
    write(
      'tsconfig.json',
      '{ "compilerOptions": { "strict": true, "module": "esnext", "moduleResolution": "bundler", "noEmit": true, "allowImportingTsExtensions": true }, "include": ["src"] }\n',
    );
    config('error');
    write('src/b.ts', B_TYPED);
    write('src/a.ts', A);
    write('clean.js', 'export const a = 1;\n');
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

  afterEach(() => {
    execFileSync('git', ['checkout', '-q', '.'], { cwd: repo });
    execFileSync('git', ['clean', '-fdq', '-e', 'node_modules'], { cwd: repo });
  });

  afterAll(() => {
    run('--stop');
    rmSync(repo, { recursive: true, force: true });
  });

  it('바뀐 것이 없으면 서버를 띄우지 않고 통과한다', () => {
    expect(run()).toEqual({ status: 0, output: '바뀐 파일이 없다\n' });
  });

  it('바뀐 파일의 위반을 잡고, 고치면 통과한다', () => {
    write('bad.js', 'var b = 1;\nexport { b };\n');
    const found = run();
    expect(found.status).toBe(1);
    expect(found.output).toContain('no-var');
    write('bad.js', 'const b = 1;\nexport { b };\n');
    expect(run()).toMatchObject({ status: 0 });
  });

  it('바뀌지 않은 파일은 보지 않는다', () => {
    write('bad.js', 'const b = 1;\nexport { b };\n');
    write('clean.js', 'export const a = 1;\n');
    expect(run().output).toContain('바뀐 파일 1개');
  });

  it('설정이 무시하는 파일은 바뀌어도 문제로 세지 않는다', () => {
    write('gen/out.js', 'var g = 1;\nexport { g };\n');
    expect(run('--max-warnings', '0')).toMatchObject({ status: 0 });
  });

  it('경고는 --max-warnings를 넘을 때만 실패다', () => {
    config('warn');
    touchLater('eslint.config.mjs');
    write('bad.js', 'var b = 1;\nexport { b };\n');
    expect(run()).toMatchObject({ status: 0 });
    expect(run('--max-warnings', '0')).toMatchObject({ status: 1 });
  });

  it('서버가 뜬 뒤 설정이 바뀌면 서버를 다시 띄워 새 설정으로 본다', () => {
    write('bad.js', 'var b = 1;\nexport { b };\n');
    expect(run()).toMatchObject({ status: 1 });
    config('off');
    touchLater('eslint.config.mjs');
    expect(run()).toMatchObject({ status: 0 });
  });

  it('다른 바뀐 파일의 지금 타입으로 본다 — 한 단계 전 타입이 아니다', () => {
    write('src/b.ts', B_TYPED.replace('n: 1', 'n: 2'));
    write('src/a.ts', `${A}\n`);
    expect(run()).toMatchObject({ status: 0 });
    write('src/b.ts', B_ANY);
    const now = run();
    expect(now.status).toBe(1);
    expect(now.output).toContain('no-unsafe-member-access');
  });

  it('lint가 도는 동안 동시에 불러도 서버를 하나 더 띄우지 않는다', async () => {
    write('src/b.ts', B_ANY);
    write('src/a.ts', `${A}\n`);
    expect(run('--restart')).toMatchObject({ status: 1 });
    const runAsync = () =>
      new Promise<number | null>(resolve => {
        spawn(process.execPath, [CHANGED], { cwd: repo, stdio: 'ignore' }).on(
          'exit',
          resolve,
        );
      });
    const codes = await Promise.all([runAsync(), runAsync(), runAsync()]);
    expect(codes).toEqual([1, 1, 1]);
    const servers = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' })
      .split('\n')
      .filter(line => line.includes('--serve') && line.includes(repo));
    expect(servers).toHaveLength(1);
  });

  function serverPid(): string {
    return execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' })
      .split('\n')
      .filter(line => line.includes('--serve') && line.includes(repo))
      .map(line => line.trim().split(' ')[0] ?? '')
      .join(',');
  }

  it('HEAD·지운 파일·tsconfig가 바뀌면 서버를 다시 띄운다', () => {
    write('bad.js', 'const b = 1;\nexport { b };\n');
    run();
    const first = serverPid();
    run();
    expect(serverPid()).toBe(first);
    touchLater('tsconfig.json');
    run();
    const afterTsconfig = serverPid();
    expect(afterTsconfig).not.toBe(first);
    rmSync(path.join(repo, 'clean.js'));
    run();
    const afterDelete = serverPid();
    expect(afterDelete).not.toBe(afterTsconfig);
    execFileSync('git', ['checkout', '-q', 'clean.js', 'tsconfig.json'], {
      cwd: repo,
    });
    execFileSync('git', ['checkout', '-q', '-b', `t${String(Date.now())}`], {
      cwd: repo,
    });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'next',
      ],
      { cwd: repo },
    );
    run();
    expect(serverPid()).not.toBe(afterDelete);
  });

  it('git이 모르는 새 파일을 지우면 그 파일을 옛 내용으로 들고 있지 않는다', () => {
    write('src/c.ts', 'export const c = { n: 1 };\n');
    write('src/d.ts', "import { c } from './c.ts';\nexport const n = c.n;\n");
    expect(run('--restart')).toMatchObject({ status: 0 });
    rmSync(path.join(repo, 'src/c.ts'));
    const now = run();
    expect(now.status).toBe(1);
    expect(now.output).toContain('no-unsafe-member-access');
  });

  it('모르는 인자는 lint하지 않고 2로 끝난다', () => {
    write('bad.js', 'var b = 1;\nexport { b };\n');
    expect(run('src/a.ts')).toMatchObject({ status: 2 });
  });

  it('무시된 파일만 바뀐 실행을 거쳐도, 되돌린 파일을 지금 내용으로 본다', () => {
    write('src/b.ts', B_ANY);
    write('src/a.ts', `${A}\n`);
    expect(run()).toMatchObject({ status: 1 });
    execFileSync('git', ['checkout', '-q', 'src/b.ts', 'src/a.ts'], {
      cwd: repo,
    });
    write('gen/out.js', 'export const g = 1;\n');
    expect(run()).toMatchObject({ status: 0 });
    execFileSync('git', ['clean', '-fdq', 'gen'], { cwd: repo });
    write('src/a.ts', `${A}\n\n`);
    expect(run()).toMatchObject({ status: 0 });
  });

  it('되돌린 파일도 지금 내용으로 본다', () => {
    write('src/b.ts', B_ANY);
    write('src/a.ts', `${A}\n`);
    expect(run()).toMatchObject({ status: 1 });
    execFileSync('git', ['checkout', '-q', 'src/b.ts'], { cwd: repo });
    expect(run()).toMatchObject({ status: 0 });
  });
});
