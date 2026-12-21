import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';

// pnpm init:project <이름> [--without=api,db,claude]
//
// 템플릿으로 만든 저장소를 한 번 초기화한다.
// 1. 고르지 않은 모듈의 파일·의존성·문서 문단을 지운다(--without, 없으면 터미널에서 묻는다).
// 2. 자리표시자 — 패키지 스코프 `@app/`과 저장소 이름 — 를 이 프로젝트 이름으로 바꾼다.
// 3. 템플릿 전용 파일(이 스크립트, 템플릿 CI, 템플릿 저장소를 관리하는 의존성 자동화)을 지우고 설치·ADR 색인·포맷을 다시 돌린다.
//
// 지우는 것은 `git rm`으로 한다 — ADR 색인(docs-index)이 git이 추적하는 파일만 보기 때문이다.

const ROOT = path.resolve(import.meta.dirname, '..');
const PLACEHOLDER_SCOPE = '@app/';
const PLACEHOLDER_NAME = 'ts-monorepo-template';
const TEXT_FILE = /\.(json|ya?ml|ts|tsx|mts|md)$/;
// 외부에서 가져온 스킬은 출처 판 그대로 둔다
const UNTOUCHED = ['.claude/skills/'];
// 템플릿을 쓰는 동안에만 필요한 것
const TEMPLATE_ONLY = [
  'scripts/init.ts',
  '.github/workflows/template-init.yml',
  // 공유 lint 규칙의 npm 배포 — 규칙은 템플릿에서만 고친다(ADR 0021)
  '.github/workflows/publish-guardrails.yml',
];
// 공유 lint 규칙(ADR 0021). 템플릿 안에서는 워크스페이스 패키지로 고치고 시험하고, 만든 저장소는 npm에 배포된 판에 의존한다 —
// 규칙을 고치는 곳이 템플릿 하나뿐이고 만든 저장소는 의존성을 올려 받는다
const GUARDRAILS_DIR = 'packages/guardrails';
const GUARDRAILS_NAME = 'lint-guardrails';
// 템플릿으로 만든 문서에서 늘 지우는 문단(`<!-- module:x:start -->`): 템플릿 사용법, 의존성 자동화
const ALWAYS_REMOVED_BLOCKS = ['template', 'deps'];

interface Module {
  /** 물을 때 보여 줄 설명 */
  label: string;
  /** 빼면 지우는 경로(파일·폴더) */
  paths: readonly string[];
  /** 빼면 package.json에서 지우는 의존성 — { package.json 경로: [이름] } */
  dependencies?: Readonly<Record<string, readonly string[]>>;
  /** 빼면 pnpm-workspace.yaml catalog에서 지우는 이름 */
  catalog?: readonly string[];
  /** 빼면 루트 package.json에서 지우는 스크립트 이름 */
  rootScripts?: readonly string[];
  /** 이 모듈을 빼면 함께 빠지는 모듈 */
  takes?: readonly ModuleName[];
}

const MODULE_NAMES = ['api', 'db', 'claude'] as const;
type ModuleName = (typeof MODULE_NAMES)[number];

const MODULES = {
  api: {
    label:
      'HTTP API(apps/api)와 계약·클라이언트(contracts·api-client·http-client)',
    paths: [
      'apps/api',
      'packages/contracts',
      'packages/api-client',
      'packages/http-client',
      'docs/adr/0002-contract-first-api.md',
      'docs/adr/0003-hono-runtime-neutral.md',
    ],
    catalog: ['hono'],
    takes: ['db'],
  },
  db: {
    label: 'DB 접근면(SqlClient·마이그레이션·SQL 저장소, PGlite 테스트)',
    paths: [
      'apps/api/src/infrastructure/persistence',
      'apps/api/src/test',
      'docs/adr/0004-portable-sql.md',
    ],
    dependencies: { 'apps/api/package.json': ['@electric-sql/pglite'] },
  },
  claude: {
    label: 'Claude 워크플로(PR 코드 리뷰·@claude 멘션·CI 자동 수정)와 .claude/',
    paths: [
      '.github/workflows/claude.yml',
      '.github/workflows/claude-code-review.yml',
      '.github/workflows/claude-ci-fix.yml',
      '.github/scripts/claude-result-error.py',
      '.github/scripts/check-fix-patch.sh',
      '.github/scripts/check-fix-patch.test.sh',
      '.github/scripts/review-markers.test.sh',
      'packages/ci-fix-guard',
      'docs/adr/0017-ci-fix-checked-by-test-results.md',
      'docs/adr/0022-scheduled-read-only-audits.md',
      'docs/adr/0023-feature-proposals-from-feedback-issues.md',
      '.claude',
    ],
  },
} as const satisfies Record<ModuleName, Module>;

// 템플릿 저장소 자신을 최신으로 유지하는 의존성 자동화. 템플릿으로 만든 프로젝트에는 늘 빠진다
const DEPS_AUTOMATION: Module = {
  label: '의존성 자동화(Renovate·업그레이드 관문·주간 의존성 점검)',
  paths: [
    'renovate.json',
    'upgrade-gates.json',
    'packages/upgrade-gates',
    '.github/workflows/upgrade-gates.yml',
    '.github/workflows/claude-deps-audit.yml',
    '.github/scripts/publish-bot-pr.sh',
    '.github/scripts/publish-bot-pr.test.sh',
    'docs/adr/0008-automated-dependency-updates.md',
    'docs/adr/0009-upgrade-gates.md',
    'docs/adr/0028-claude-code-action-automerged-too.md',
  ],
  rootScripts: ['gates'],
};

/** 모듈 이름이면 목록에서 찾은 그 값, 아니면 undefined — 입력 문자열을 ModuleName이라고 믿지 않는다 */
const moduleName = (value: string) => MODULE_NAMES.find(m => m === value);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv: readonly string[]) {
  const [name, ...rest] = argv;
  if (name === undefined || !/^[a-z][a-z0-9-]*$/.test(name)) {
    fail(
      '사용: pnpm init:project <이름> [--without=api,db,claude] — 이름은 소문자로 시작하고 소문자·숫자·-만',
    );
  }
  let without: Set<ModuleName> | undefined;
  for (const arg of rest) {
    const m = /^--without=(.*)$/.exec(arg);
    if (!m) fail(`모르는 인자: ${arg}`);
    without = new Set();
    for (const item of (m[1] ?? '').split(',').filter(s => s !== '')) {
      const found = moduleName(item);
      if (found === undefined) {
        fail(`모르는 모듈: ${item} (${MODULE_NAMES.join('·')} 중에서)`);
      }
      without.add(found);
    }
  }
  return { name, without };
}

async function ask(): Promise<Set<ModuleName>> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const without = new Set<ModuleName>();
  try {
    for (const name of MODULE_NAMES) {
      if (without.has(name)) continue;
      const answer = await rl.question(
        `${name} — ${MODULES[name].label}: 넣을까요? [Y/n] `,
      );
      if (/^n/i.test(answer.trim())) without.add(name);
      if (without.has(name)) {
        for (const taken of takesOf(name)) without.add(taken);
      }
    }
  } finally {
    rl.close();
  }
  return without;
}

function takesOf(name: ModuleName): readonly ModuleName[] {
  const module: Module = MODULES[name];
  return module.takes ?? [];
}

/** 함께 빠지는 모듈까지 넓힌다 */
function closure(without: ReadonlySet<ModuleName>): Set<ModuleName> {
  const all = new Set(without);
  for (const name of without) for (const t of takesOf(name)) all.add(t);
  return all;
}

const run = (command: string, args: readonly string[]) =>
  execFileSync(command, args, { cwd: ROOT, stdio: 'inherit' });

function gitRemove(paths: readonly string[]) {
  const present = paths.filter(p => existsSync(path.join(ROOT, p)));
  if (present.length === 0) return;
  run('git', ['rm', '-r', '-q', '--ignore-unmatch', '--', ...present]);
  // git이 추적하지 않는 잔여물(node_modules·.turbo)까지 지운다 — 남으면 폴더가 있는 것처럼 보인다
  for (const p of present) {
    rmSync(path.join(ROOT, p), { recursive: true, force: true });
  }
}

function editJson(file: string, edit: (json: Record<string, unknown>) => void) {
  const full = path.join(ROOT, file);
  if (!existsSync(full)) return;
  const parsed: unknown = JSON.parse(readFileSync(full, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail(`${file}: JSON 객체가 아니다`);
  }
  const json = { ...parsed };
  edit(json);
  writeFileSync(full, `${JSON.stringify(json, null, 2)}\n`);
}

function dropKeys(value: unknown, keys: readonly string[]): unknown {
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([k]) => !keys.includes(k)),
  );
}

function removeDependencies(file: string, names: readonly string[]) {
  editJson(file, json => {
    for (const field of ['dependencies', 'devDependencies'] as const) {
      if (field in json) json[field] = dropKeys(json[field], names);
    }
  });
}

/** 의존성 목록에서 `name`이 워크스페이스(`workspace:*`)를 가리키면 `version`으로 바꾼다 */
function pinWorkspaceDependency(
  value: unknown,
  name: string,
  version: string,
): unknown {
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, spec]) => [
      key,
      key === name && spec === 'workspace:*' ? version : spec,
    ]),
  );
}

/**
 * 만든 저장소가 의존할 공유 lint 패키지의 판. 보통은 템플릿의 `version` 그대로이고, 그 판이 npm에 있는지 먼저 본다 — 판을 올린 머지
 * 뒤 배포 잡(publish-guardrails.yml)이 끝나기 전이거나 실패했으면 없다. 아무것도 지우기 전에 부르므로, 멈춰도 저장소가 반쯤
 * 바뀌지 않는다. 템플릿 CI는 `GUARDRAILS_TARBALL`(그 PR에서 `pnpm pack`한 tarball)을 주어 아직 배포되지 않은 그 PR의 규칙을 시험한다
 */
function guardrailsSpec(): string {
  const tarball = process.env['GUARDRAILS_TARBALL'];
  if (tarball !== undefined && tarball !== '') {
    if (!existsSync(tarball)) fail(`GUARDRAILS_TARBALL이 없다: ${tarball}`);
    return `file:${path.resolve(tarball)}`;
  }
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(ROOT, GUARDRAILS_DIR, 'package.json'), 'utf8'),
  );
  const version =
    typeof manifest === 'object' && manifest !== null && 'version' in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== 'string') {
    fail(`${GUARDRAILS_DIR}/package.json에 version이 없다`);
  }
  try {
    execFileSync('npm', ['view', `${GUARDRAILS_NAME}@${version}`, 'version'], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (error) {
    const stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
    fail(
      stderr.includes('E404')
        ? `${GUARDRAILS_NAME}@${version}이 npm에 아직 없다 — 템플릿의 배포 잡(publish-guardrails.yml)이 끝난 뒤 다시 실행한다`
        : `npm에서 ${GUARDRAILS_NAME}@${version}을 확인하지 못했다:
${stderr || String(error)}`,
    );
  }
  return version;
}

/** 만든 저장소가 템플릿 안의 공유 lint 패키지 대신 `spec`(배포된 같은 판)에 의존하게 한다 */
function useReleasedGuardrails(spec: string) {
  const manifests = execFileSync('git', ['ls-files', '*package.json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(f => f !== '' && !f.startsWith(`${GUARDRAILS_DIR}/`));
  for (const file of manifests) {
    editJson(file, json => {
      for (const field of ['dependencies', 'devDependencies'] as const) {
        if (field in json) {
          json[field] = pinWorkspaceDependency(
            json[field],
            GUARDRAILS_NAME,
            spec,
          );
        }
      }
    });
  }
  gitRemove([GUARDRAILS_DIR]);
}

function removeCatalogEntries(names: readonly string[]) {
  const file = path.join(ROOT, 'pnpm-workspace.yaml');
  const lines = readFileSync(file, 'utf8').split('\n');
  const kept = lines.filter(
    line =>
      !names.some(
        n => line.startsWith(`  ${n}:`) || line.startsWith(`  '${n}':`),
      ),
  );
  writeFileSync(file, kept.join('\n'));
}

/**
 * `<!-- module:x:start -->` … `<!-- module:x:end -->` 문단: 뺀 모듈은 통째로, 넣은 모듈은 표시만 지운다.
 * ALWAYS_REMOVED_BLOCKS(템플릿 사용법·의존성 자동화)는 늘 지운다
 */
function applyModuleBlocks(text: string, without: ReadonlySet<ModuleName>) {
  const removed = text.replace(
    /^[ \t]*<!-- module:([a-z]+):start -->\n[\s\S]*?^[ \t]*<!-- module:\1:end -->\n/gm,
    (block, name: string) =>
      ALWAYS_REMOVED_BLOCKS.includes(name) || [...without].some(m => m === name)
        ? ''
        : block,
  );
  return removed.replace(/^[ \t]*<!-- module:[a-z]+:(start|end) -->\n/gm, '');
}

function trackedTextFiles(): string[] {
  return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(
      f =>
        TEXT_FILE.test(f) &&
        !UNTOUCHED.some(prefix => f.startsWith(prefix)) &&
        existsSync(path.join(ROOT, f)) &&
        // CLAUDE.md는 AGENTS.md를 가리키는 링크다 — 원본만 고친다
        !lstatSync(path.join(ROOT, f)).isSymbolicLink(),
    );
}

const args = parseArgs(process.argv.slice(2));
const guardrails = guardrailsSpec();
const without = closure(
  args.without ?? (process.stdin.isTTY ? await ask() : new Set()),
);

for (const module of [
  ...[...without].map((name): Module => MODULES[name]),
  DEPS_AUTOMATION,
]) {
  gitRemove(module.paths);
  for (const [file, names] of Object.entries(module.dependencies ?? {})) {
    removeDependencies(file, names);
  }
  if (module.catalog) removeCatalogEntries(module.catalog);
  const scripts = module.rootScripts ?? [];
  if (scripts.length > 0) {
    editJson('package.json', json => {
      json['scripts'] = dropKeys(json['scripts'], scripts);
    });
  }
}

useReleasedGuardrails(guardrails);
gitRemove(TEMPLATE_ONLY);
editJson('package.json', json => {
  json['scripts'] = dropKeys(json['scripts'], ['init:project']);
});

let changed = 0;
for (const file of trackedTextFiles()) {
  const full = path.join(ROOT, file);
  const before = readFileSync(full, 'utf8');
  const after = applyModuleBlocks(before, without)
    .replaceAll(PLACEHOLDER_SCOPE, `@${args.name}/`)
    .replaceAll(PLACEHOLDER_NAME, args.name);
  if (after !== before) {
    writeFileSync(full, after);
    changed += 1;
  }
}

console.log(
  `\n이름: @app/ → @${args.name}/, ${PLACEHOLDER_NAME} → ${args.name} (파일 ${String(changed)}개)`,
);
console.log(
  `뺀 모듈: ${without.size === 0 ? '없음' : [...without].join(', ')}\n`,
);

// 지운 패키지가 lockfile에 남아 있으니 갱신을 허락한다(CI에서는 pnpm이 기본으로 frozen이다)
run('pnpm', ['install', '--no-frozen-lockfile']);
run('pnpm', ['docs:index']);
run('pnpm', ['format']);
run('git', ['add', '-A']);

console.log(
  '\n끝. 다음: pnpm turbo run lint check-types test → 커밋 → README.md를 프로젝트 소개로, AGENTS.md의 "목적"을 채운다',
);
