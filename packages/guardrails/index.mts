import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments';
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';
import type { Linter, Rule } from 'eslint';

/**
 * 셀렉터 하나를 막는 규칙. 하는 일은 `no-restricted-syntax`와 같고 규칙 이름만 따로다 — `no-restricted-syntax`는 설정 블록마다
 * 통째로 덮어써져서, 공통 규칙이 그 이름을 쓰면 자기 목록을 둔 패키지(도메인의 `noTopLevelEffects`)에서 조용히 빠진다.
 * 이름이 따로면 덮이지 않고, 예외를 열 때도(ADR 0007) 그 규칙 하나만 꺼진다.
 */
function bannedSyntax(selector: string, message: string): Rule.RuleModule {
  return {
    meta: { type: 'problem', schema: [] },
    create: context => ({
      [selector]: (node: Rule.Node) => context.report({ node, message }),
    }),
  };
}

/**
 * 이 패키지가 정의하는 규칙의 접두(`local/<규칙>`). 워크스페이스 스코프를 접두로 쓰지 않는다 — init이 글에 적힌 스코프를 새
 * 프로젝트 이름으로 바꾸는데, 문자열을 이어 붙여 만든 접두는 바뀌지 않아 규칙을 가리키는 글(테스트·예외 블록)과 어긋난다
 */
const LOCAL_PLUGIN = 'local';

/** 앰비언트 블록(`declare global`·`declare module`·`declare namespace`) — 안의 선언은 구현 없이 바깥에 있는 것을 서술한다 */
const AMBIENT_BLOCK = 'TSModuleDeclaration[declare=true]';
/** 실행할 때 값이 되는 선언 */
const VALUE_DECLARATION =
  ':matches(VariableDeclaration, TSDeclareFunction, ClassDeclaration, TSEnumDeclaration)';

/** zod를 내보내는 모듈 — `zod`와 그 하위 경로(`zod/mini`·`zod/v4`·`zod/v3` …) */
const ZOD_MODULE = /^zod(\/|$)/;

/**
 * 검사 없이 출력 타입을 주장하는 zod 스키마(ADR 0025) — zod가 내보내는 이름과 알릴 말. 고른 기준은 하나다: 출력 타입이 any이거나,
 * 인자에 묶이지 않은 타입 매개변수다. `typeArguments`가 참이면 타입 인자를 적어 부를 때만 막는다(`z.string()`은 된다).
 * 객체가 아니라 Map이다 — 객체는 `constructor` 같은 프로토타입의 이름도 있는 이름으로 답한다
 */
const UNCHECKED_SCHEMAS = new Map<
  string,
  { typeArguments: boolean; message: string }
>([
  [
    'custom',
    {
      typeArguments: false,
      message:
        '`z.custom`은 출력 타입을 확인 없이 주장한다 — 검사 함수를 안 주면 무엇이든 통과하고, 줘도 그 함수가 그 타입을 확인하는지 컴파일러가 보지 않는다(타입 서술과 같다). 모양은 스키마로 적고(`z.object`·`z.enum`·`z.templateLiteral`·`z.instanceof`), 모르는 값은 `z.unknown()`으로 받아 쓰는 곳에서 좁힌다(ADR 0025).',
    },
  ],
  [
    'any',
    {
      typeArguments: false,
      message:
        '`z.any()`의 출력은 any라 어떤 타입 자리에도 들어간다(`const s: z.ZodType<User> = z.any()`가 컴파일된다) — 모르는 값은 `z.unknown()`으로 받아 쓰는 곳에서 좁힌다(ADR 0025).',
    },
  ],
  [
    'string',
    {
      typeArguments: true,
      message:
        '`z.string<T>()`는 문자열이기만 하면 통과시키면서 출력 타입을 T라고 주장한다 — 타입 인자를 적지 않고, 값의 목록은 `z.enum`·`z.literal`로, 꼴은 `z.templateLiteral`·`.regex()`로 적는다(ADR 0025).',
    },
  ],
]);

/** 규칙이 보는 노드. 스코프가 주는 참조(식별자)에는 `parent` 타입이 없어, 조상은 `getAncestors`로 얻는다 */
type SourceNode = ReturnType<
  Rule.RuleContext['sourceCode']['getAncestors']
>[number];

/**
 * 글자로 적힌 이름 — `x.name`·`x['name']`·`` x[`name`] ``·`{ name }`·`import { name }`. 계산해서 꺼내는 이름(`x[key]`)은 알 수
 * 없다
 */
function writtenName(node: SourceNode, computed: boolean): string | undefined {
  if (node.type === 'Identifier') return computed ? undefined : node.name;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** zod 이름 공간을 가리키는 내보낸 이름 — `import { z }`, 그리고 이름 공간 안의 `ns.z`·`ns.default` */
const ZOD_NAMESPACES = ['z', 'default'];

/**
 * zod 이름 공간 바로 아래에 `UNCHECKED_SCHEMAS`의 이름을 직접 적은 꼴을 막는다 — 가져오기(`import { custom }`), 멤버(`z.custom`·
 * `z['custom']`·`ns.z.custom`), 풀어 꺼내기(`const { custom } = z`). 이름 공간 아래의 다른 묶음(`z.coerce.string<T>()` — 타입
 * 인자가 입력 타입이다)은 보지 않는다. 셀렉터 하나가 아니라 스코프를 보는 것은 이름(`z`)이 아니라 가져온 경로로 가리려는 것이다 —
 * 이름으로 가리면 가져올 때 이름만 바꿔(`import { z as y }`) 빠져나간다.
 */
const uncheckedSchema: Rule.RuleModule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const { sourceCode } = context;

    /** `at`이 zod가 내보낸 `name`을 가리킨다 — 어떻게 쓰든 막는 이름이면 알린다 */
    function checkName(name: string | undefined, at: SourceNode): void {
      const banned =
        name === undefined ? undefined : UNCHECKED_SCHEMAS.get(name);
      if (banned !== undefined && !banned.typeArguments) {
        context.report({ node: at, message: banned.message });
      }
    }

    /** `at`이 zod가 내보낸 `name`을 가리키고 그 부모가 `parent`다 — 타입 인자를 적어 부를 때만 막는 이름이면 그 호출을 알린다 */
    function checkCall(
      name: string | undefined,
      at: SourceNode,
      parent: SourceNode | undefined,
    ): void {
      const banned =
        name === undefined ? undefined : UNCHECKED_SCHEMAS.get(name);
      // 타입 인자(`typeArguments`)는 typescript-eslint가 더하는 속성이라 ESLint의 노드 타입에 없다
      if (
        banned?.typeArguments === true &&
        parent?.type === 'CallExpression' &&
        parent.callee === at &&
        'typeArguments' in parent &&
        parent.typeArguments != null
      ) {
        context.report({ node: parent, message: banned.message });
      }
    }

    /** zod 이름 공간을 가리키는 참조에서 꺼내는 이름을 본다. 이름 공간을 가리키는 이름(`ns.z`·`ns.default`)이 이어지는 동안은 따라간다 */
    function followNamespace(reference: SourceNode): void {
      const ancestors = sourceCode.getAncestors(reference).reverse();
      let at = reference;
      for (const [index, parent] of ancestors.entries()) {
        if (parent.type === 'MemberExpression' && parent.object === at) {
          const name = writtenName(parent.property, parent.computed);
          at = parent;
          if (name !== undefined && ZOD_NAMESPACES.includes(name)) continue;
          checkName(name, at);
          checkCall(name, at, ancestors[index + 1]);
          return;
        }
        const pattern =
          parent.type === 'VariableDeclarator' && parent.init === at
            ? parent.id
            : parent.type === 'AssignmentExpression' && parent.right === at
              ? parent.left
              : undefined;
        if (pattern?.type === 'ObjectPattern') {
          for (const property of pattern.properties) {
            if (property.type === 'Property') {
              checkName(writtenName(property.key, property.computed), property);
            }
          }
        }
        return;
      }
    }

    return {
      ImportDeclaration(node) {
        if (
          typeof node.source.value !== 'string' ||
          !ZOD_MODULE.test(node.source.value)
        ) {
          return;
        }
        for (const specifier of node.specifiers) {
          // 이름 공간·기본 가져오기는 그 자체가 이름 공간이다
          const name =
            specifier.type === 'ImportSpecifier'
              ? writtenName(specifier.imported, false)
              : undefined;
          const isNamespace =
            name === undefined || ZOD_NAMESPACES.includes(name);
          checkName(name, specifier);
          for (const variable of sourceCode.getDeclaredVariables(specifier)) {
            for (const { identifier } of variable.references) {
              // JSX 이름(`<z.Tag />`)은 스키마를 부르는 자리가 아니다
              if (identifier.type !== 'Identifier') continue;
              if (isNamespace) {
                followNamespace(identifier);
              } else {
                checkCall(
                  name,
                  identifier,
                  sourceCode.getAncestors(identifier).at(-1),
                );
              }
            }
          }
        }
      },
    };
  },
};

/**
 * 컴파일러가 확인하지 않는 타입 주장(ADR 0018·0020·0025) — 단언(`as`·`!`, ADR 0016)을 막은 뒤 같은 일을 하는 다른 문법이다.
 * `base`가 여기 있는 규칙을 전부 켠다.
 */
const typeClaims = {
  rules: {
    // 함수 본문·오버로드·declare·타입 별칭 어디에 적었든 막는다 — 구현에 붙은 것만 막으면 서술을 붙인 오버로드(구현은
    // boolean)와 본문이 빈 `asserts`가 그대로 통과한다
    'no-type-predicate': bannedSyntax(
      'TSTypePredicate',
      '타입 서술(`x is T`·`asserts x`)은 컴파일러가 본문을 확인하지 않는 단언이다 — 반환 타입을 적지 않으면 TS가 본문에서 확인한 서술을 추론한다. 목록의 값인지는 목록에서 찾아 돌려주고(`find`), 바깥 입력은 스키마(zod)로 파싱한다(ADR 0018).',
    ),
    // 변수·필드·accessor 선언의 `!`. no-non-null-assertion은 식의 `!`(`x!`)만 본다
    'no-definite-assignment-assertion': bannedSyntax(
      '[definite=true]',
      '확정 대입 단언(`x!: T`)은 초기화 검사를 확인 없이 끈다 — 선언할 때 값을 주거나 생성자에서 대입하고, 없을 수 있으면 `| undefined`로 적어 쓰는 곳에서 확인한다(ADR 0018).',
    ),
    // `x!: T`와 같은 일을 하는 다른 한 단어. 최상위 `declare` 값 선언과 앰비언트 블록 안의 값은 no-ambient-value가 본다
    'no-declare-field': bannedSyntax(
      'PropertyDefinition[declare=true]',
      '`declare` 필드는 초기화 검사를 끄고, 실행할 때는 필드를 만들지 않는다(값이 undefined다) — 선언할 때 값을 주거나 생성자에서 대입하고, 없을 수 있으면 `| undefined`로 적는다(ADR 0018).',
    ),
    // 본문 없는 함수·메서드 가운데 앰비언트가 아닌 것이 오버로드 시그니처다(TS는 구현이 바로 뒤따르게 한다). 앰비언트 쪽은
    // no-ambient-value가, abstract 메서드는 노드가 달라(TSAbstractMethodDefinition) 걸리지 않는다
    'no-overload-signature': bannedSyntax(
      `TSDeclareFunction:not([declare=true]):not(${AMBIENT_BLOCK} TSDeclareFunction), MethodDefinition[value.type="TSEmptyBodyFunctionExpression"]:not(ClassDeclaration[declare=true] MethodDefinition):not(${AMBIENT_BLOCK} MethodDefinition)`,
      '오버로드 시그니처는 구현과 느슨하게만 맞춰 봐서 확인 없는 타입 주장이 된다(`unknown`을 돌려주는 구현에 `T`를 돌려주는 오버로드가 컴파일된다) — 입력마다 함수를 나누거나, 이름으로 인덱싱한 mapped type에서 찾아 부르거나, 합집합을 돌려주고 호출부가 좁힌다(ADR 0020).',
    ),
    // `declare` 값 선언, 앰비언트 블록 안의 값, 본문 없는 `declare module 'x';`(그 모듈에서 가져오는 것을 모두 any로 만든다 —
    // `.ts`에서는 moduleDetection: force 때문에 tsc가 막지만, `.d.ts`에 예외를 열면 열린다). 블록 안의 interface·type(타입만인
    // 보강)은 걸리지 않는다(ADR 0011이 허용한다)
    'no-ambient-value': bannedSyntax(
      `${VALUE_DECLARATION}[declare=true], ${AMBIENT_BLOCK} ${VALUE_DECLARATION}, ${AMBIENT_BLOCK}:not([body])`,
      "앰비언트 값 선언(`declare const`·`declare function`…, `declare global`·`declare module` 안의 값)은 구현 없이 그 값이 있고 그 타입이라고 주장한다. 본문 없는 `declare module 'x';`는 그 모듈을 통째로 any로 만든다 — 값은 모듈에서 import하고, 바깥에서 오는 값(전역·환경 변수·타입 없는 패키지)은 unknown으로 받아 스키마로 파싱한다. 타입만인 선언(interface·type)은 된다(ADR 0020).",
    ),
    // 문법이 아니라 라이브러리(zod)의 길이다 — 바깥 입력을 스키마로 파싱하라고 해 둔 자리에서, 스키마가 검사 없이 타입을 주장한다
    'no-unchecked-schema': uncheckedSchema,
  },
};

// 선언 파일 자체를 막는 규칙(ADR 0020). 그 안의 선언은 `declare` 없이도 앰비언트라 위의 셀렉터가 보지 못하고
// (`export const c: number;`), 파일 이름으로만 가릴 수 있어서 `base`가 선언 파일에서만 켠다
const declarationFile = bannedSyntax(
  'Program',
  '선언 파일(`.d.ts`·`.d.mts`·`.d.cts`·`.d.<확장자>.ts`)은 구현 없이 타입을 주장하고, 그 안의 선언은 `declare` 없이도 앰비언트라 다른 규칙이 보지 못한다 — 타입은 `.ts`에 두고, 도구가 만드는 타입 참조(`/// <reference types="…" />`)는 tsconfig의 `types`로 옮긴다(ADR 0020).',
);

/**
 * TS가 선언 파일로 보는 이름 — `.d.ts`, `.d.mts`·`.d.cts`(TS 4.7), 임의 확장자의 선언 `.d.<확장자>.ts`(TS 5.0, `app.d.css.ts`).
 * `.d.ts`만 잡으면 확장자만 바꿔 빠져나간다(TS 6.0.3에서 넷 모두 `export const c: number;`를 받는 것을 확인)
 */
const DECLARATION_FILES = ['**/*.d.{ts,mts,cts}', '**/*.d.*.ts'];

/** 저장소 루트에만 있는 파일 — 워크스페이스 설정과 lockfile. 하위 패키지에는 두지 않는다 */
const ROOT_MARKERS = [
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
];

/**
 * `start`에서 위로 올라가며 루트 표지 파일이 처음 있는 폴더. 없으면 `undefined`. 경로 문자열(`node_modules`의 자리)로 추측하지
 * 않는다 — 패키지가 저장소 밖 store(pnpm 전역 가상 store)나 하위 패키지의 `node_modules`에 깔리면 그 추측이 엉뚱한 폴더를 잡는다.
 * 파일 시스템 경로라 import 별칭을 쓸 수 없다
 */
export function repoRootFrom(start: string): string | undefined {
  for (let at = start; ; at = path.dirname(at)) {
    if (ROOT_MARKERS.some(marker => existsSync(path.join(at, marker)))) {
      return at;
    }
    if (path.dirname(at) === at) return undefined;
  }
}

/**
 * tsconfig를 찾는 기준 폴더(아래 `tsconfigRootDir`, ADR 0019) — 이 설정을 쓰는 저장소의 루트. 워크스페이스 안에서 쓰면(이 파일이
 * `node_modules` 밖이다) 이 파일 위치에서 찾아 프로세스와 상관없이 늘 같은 값이다. 설치된 패키지로 쓰면 이 파일 위치는 소비 저장소를
 * 말해 주지 않으므로(store가 저장소 밖일 수 있다) ESLint를 띄운 폴더(`process.cwd()`)에서 찾는다. 레이어(`layers`)는 이 값을
 * 쓰지 않고 자기 패키지에서 다시 찾는다
 */
const TSCONFIG_ROOT = import.meta.dirname.includes(
  `${path.sep}node_modules${path.sep}`,
)
  ? (repoRootFrom(process.cwd()) ?? process.cwd())
  : (repoRootFrom(import.meta.dirname) ?? import.meta.dirname);

/**
 * 공통 규칙. 각 앱·패키지는 자기 경로의 eslint.config.mts에서 `base`를 펼치고
 * 그 위에 자기 규칙만 얹는다 (상속 구조). 타입 정보를 쓰는 규칙도 여기 있어 모든 TS 파일에 켜진다 — 패키지마다 켤 것이 없다.
 *
 * ESLint 10은 린트하는 파일의 디렉터리에서 위로 올라가며 가장 가까운 설정 파일을 쓴다.
 * 그래서 패키지 안의 파일은 그 패키지 설정이 적용된다. 이 패키지가 바뀌면 turbo가
 * 의존 패키지의 lint 캐시를 무효화한다(워크스페이스 의존성 → transit 해시).
 */
export const base = defineConfig([
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/.turbo/**'],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // 타입 정보를 쓰는 규칙(ADR 0019) — any 흘리기, 기다리지 않은 promise, 객체를 문자열로 찍기 등. 파일마다 가장 가까운 tsconfig
    // 프로젝트의 타입으로 판단하고, 어느 tsconfig에도 없는 TS 파일은 건너뛰지 않고 파싱 오류로 멈춘다.
    // recommended는 바로 위에 있어 타입 정보를 쓰는 규칙만 더한다. 아래 블록보다 앞에 둬서 base가 바꾼 옵션이 이긴다.
    // 선언 파일은 뺀다 — 파일째 막혀(no-declaration-file, ADR 0020) 이 규칙들이 볼 것이 없고, 저장소에 없는 선언 파일 경로로
    // 넣는 가드 테스트 탐침이 project service 없이 파싱되게 한다(다시 넣으면 그 탐침들이 파싱 오류로 실패한다)
    files: ['**/*.{ts,tsx,mts,cts}'],
    ignores: DECLARATION_FILES,
    extends: [tseslint.configs.recommendedTypeCheckedOnly],
    languageOptions: {
      parserOptions: {
        projectService: true,
        // tsconfig를 이 디렉터리까지만 찾는다 — 루트로 둬야 패키지의 eslint.config.mts(패키지 tsconfig 밖)를 루트 tsconfig.json으로
        // 찾는다. 명시해야 한 프로세스가 여러 패키지 설정을 읽을 때(가드 테스트·에디터) "tsconfig 루트 후보가 여럿"이라는 거부도 없다
        tsconfigRootDir: TSCONFIG_ROOT,
      },
    },
  },
  {
    // 규칙은 설정 파일에서만 바뀐다 — 코드 주석(eslint-disable 등)으로 끄는 길을 막아, 예외가 늘 설정 diff로 드러나게.
    // noInlineConfig는 주석을 무시하고 경고만 내므로, "끈 줄 알았는데 안 꺼진" 죽은 주석이 남지 않게 주석 자체를 오류로 만든다
    plugins: {
      '@eslint-community/eslint-comments': eslintComments,
      [LOCAL_PLUGIN]: {
        rules: { ...typeClaims.rules, 'no-declaration-file': declarationFile },
      },
    },
    linterOptions: { noInlineConfig: true, reportUnusedInlineConfigs: 'error' },
    rules: {
      '@eslint-community/eslint-comments/no-use': 'error',
      eqeqeq: ['error', 'smart'],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // 타입 전용 import는 TS의 verbatimModuleSyntax가 강제한다 — 여기선 표기만 맞춘다
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'inline-type-imports' },
      ],
      // 상대 경로 import 대신 패키지 이름이나 package.json imports(#/)를 쓴다
      'no-restricted-imports': ['error', relativeImportBan()],
      // 타입 오류를 덮는 문법은 막는다(ADR 0016) — 아래 셋은 컴파일러의 판단을 검증 없이 뒤집는다.
      // 단언(`x as T`·`<T>x`)은 확인하지 않은 값에 타입을 붙인다. `as const`와 `satisfies`는 타입을 좁히거나 맞춰 볼 뿐이라 걸리지 않는다
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'never' },
      ],
      // `!`는 null·undefined일 수 있다는 오류를 확인 없이 지운다 — 진입점에서 좁히거나 없을 때의 동작을 적는다
      '@typescript-eslint/no-non-null-assertion': 'error',
      // `@ts-expect-error`는 설명을 붙여도 그 줄의 오류를 무엇이든 삼킨다(나중에 생긴 다른 오류까지). 나머지 옵션은 규칙 기본값 그대로다
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-expect-error': true },
      ],
      // 컴파일러가 확인하지 않는 타입 주장(ADR 0018·0020·0025) — typeClaims에 둔 규칙은 빠짐없이 켠다
      ...Object.fromEntries(
        Object.keys(typeClaims.rules).map(
          name => [`${LOCAL_PLUGIN}/${name}`, 'error'] as const,
        ),
      ),
    },
  },
  {
    files: DECLARATION_FILES,
    rules: { [`${LOCAL_PLUGIN}/no-declaration-file`]: 'error' },
  },
]);

/** 테스트·테스트 헬퍼 파일 (Node에서만 돈다) */
export const TEST_FILES = ['**/*.test.{ts,tsx}', '**/src/test/**'];

/**
 * 순수 코드(브라우저·서버 어디서나 도는 코드)에서 Node 전용 모듈을 막는 규칙.
 * `no-restricted-imports`는 블록마다 통째로 덮어써지므로 상대 경로 금지 패턴도 함께 담는다.
 */
export const noNodeBuiltins: Linter.RulesRecord = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        ...relativeImportBan().patterns,
        {
          group: ['node:*'],
          message:
            '이 코드는 Node 밖(브라우저 등)에서도 돈다. Node 전용 모듈은 조립 지점(main)·테스트·스크립트에서만 쓴다.',
        },
      ],
    },
  ],
};

function relativeImportBan() {
  return {
    patterns: [
      {
        regex: '^\\.{1,2}/',
        message:
          '상대 경로 대신 `#/...`(package.json imports)나 패키지 이름으로 가져온다.',
      },
    ],
  };
}

// ── 레이어 경계 (eslint-plugin-boundaries) ─────────────────────────────────
// 클린 아키텍처의 의존 방향을 element로 적는다: element는 폴더 단위,
// 기본 금지, 허용만 나열한다 — 로컬 레이어·워크스페이스 패키지·npm 모듈·Node 코어 모듈 모두.
// 같은 element 안은 자유이고, 프로덕션은 테스트 파일을 import할 수 없으며, 테스트는 무엇이든 import한다.

/**
 * 워크스페이스 패키지 하나가 element 하나다 — 새 패키지가 생겨도 누가 열 수 있는지는 layers에 적어야 열린다. 워크스페이스
 * (`pnpm-workspace.yaml`)의 `packages/`만 읽는다 — 패키지 하나뿐인 소비 저장소에 우연히 있는 `packages/` 폴더(산출물 등)를
 * 패키지로 보지 않게. 없으면 빈 목록이다. 불러올 때가 아니라 `layers()`를 부를 때 읽는다 — 불러오기만 하는 저장소가 없는 폴더를
 * 읽다 멈추지 않게
 */
function workspacePackagesOf(root: string): string[] {
  const dir = path.join(root, 'packages');
  if (!existsSync(path.join(root, 'pnpm-workspace.yaml')) || !existsSync(dir)) {
    return [];
  }
  return (
    readdirSync(dir, { withFileTypes: true })
      // 숨김 폴더(도구가 만드는 .claude/ 등)는 패키지가 아니다
      .filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => d.name)
  );
}

const pkgType = (name: string) => `pkg:${name}`;

export interface Layer {
  /** element 이름 */
  type: string;
  /** 패키지 루트 기준 폴더. **배열 순서가 우선순위** — 구체 폴더를 먼저, 폴백(src)을 마지막에 */
  pattern: string | string[];
  /** import할 수 있는 같은 패키지의 다른 레이어 */
  allow?: string[];
  /** import할 수 있는 워크스페이스 패키지(packages/ 아래 폴더 이름) */
  packages?: string[];
  /** import할 수 있는 npm 모듈(micromatch, 예: 'hono', '@astryxdesign/**') */
  externals?: string[];
  /** Node 코어 모듈(node:*) 허용 — 로컬 스크립트·테스트 헬퍼만 */
  core?: boolean;
  /** 지정하면 다른 레이어는 이 파일(레이어 폴더 기준)로만 들어올 수 있다 — DDD 모듈의 공개 API */
  entry?: string;
}

export function layers(packageDir: string, list: Layer[]) {
  // 루트는 이 파일이 깔린 자리가 아니라 레이어를 적는 패키지에서 위로 찾는다 — 그래서 루트는 늘 packageDir 자신이거나 그 위이고,
  // 레이어 패턴이 `../`로 저장소 밖을 가리켜 아무 파일에도 맞지 않은 채 경계 검사가 조용히 꺼지는 일이 없다
  const root = repoRootFrom(packageDir) ?? packageDir;
  const workspacePackages = workspacePackagesOf(root);
  const unknownPackages = list
    .flatMap(l => l.packages ?? [])
    .filter(p => !workspacePackages.includes(p));
  if (unknownPackages.length > 0) {
    throw new Error(`없는 워크스페이스 패키지: ${unknownPackages.join(', ')}`);
  }

  const rel = path.relative(root, packageDir);
  // 패키지가 곧 저장소 루트면(패키지 하나뿐인 소비 저장소) rel이 빈 문자열이다 — 앞에 `/`를 붙이면 아무것도 맞지 않는다
  const anchor = (p: string) => (rel === '' ? p : `${rel}/${p}`);
  const withEntry = list.filter(l => l.entry !== undefined);

  return defineConfig({
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: path.join(packageDir, 'tsconfig.json'),
        },
      },
      // 워크스페이스 패키지는 pnpm 심링크의 realpath(packages/...)로 해석되므로 기준 경로를 워크스페이스 루트로 둔다
      'boundaries/root-path': root,
      'boundaries/elements-single-match': true,
      'boundaries/elements': [
        ...list.map(l => ({
          type: l.type,
          pattern: [l.pattern].flat().map(anchor),
        })),
        ...workspacePackages.map(name => ({
          type: pkgType(name),
          pattern: `packages/${name}`,
        })),
      ],
      'boundaries/files': [
        { category: 'test', pattern: ['**/*.test.*', '**/*.spec.*'] },
      ],
      // 배럴의 `export * from`도 의존성으로 센다 — 안 세면 배럴 한 줄로 경계를 우회한다
      'boundaries/dependency-nodes': ['import', 'dynamic-import', 'export'],
    },
    rules: {
      // 어떤 element에도 없는 로컬 파일을 import하면 정책 검사를 건너뛰므로 막는다
      'boundaries/no-unknown-dependencies': 'error',
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          // 외부 npm 모듈·Node 코어 모듈도 검사한다 — 프레임워크가 안쪽 레이어로 새지 않게
          checkAllOrigins: true,
          // 같은 element 안도 검사해야 "프로덕션이 옆자리 *.test.ts를 import"를 잡는다
          checkInternals: true,
          // 평가 규칙: 마지막으로 매치된 policy가 이긴다
          policies: [
            ...list.map(l => ({
              from: { element: { type: l.type } },
              allow: [
                {
                  to: {
                    element: {
                      types: {
                        anyOf: [
                          ...(l.allow ?? []),
                          ...(l.packages ?? []).map(pkgType),
                        ],
                      },
                    },
                  },
                },
                ...(l.externals?.length
                  ? [
                      {
                        to: {
                          module: { origin: 'external', source: l.externals },
                        },
                      },
                    ]
                  : []),
                ...(l.core ? [{ to: { module: { origin: 'core' } } }] : []),
              ],
            })),
            // DDD 모듈의 공개 API: 다른 레이어는 entry 파일로만 들어온다(같은 레이어 안은 아래 internal이 다시 연다)
            ...withEntry.map(l => ({
              disallow: {
                to: {
                  element: { type: l.type, fileInternalPath: `!${l.entry}` },
                },
              },
            })),
            {
              dependency: { relationship: { from: 'internal' } },
              allow: { to: { module: { origin: 'local' } } },
            },
            { disallow: { to: { file: { categories: 'test' } } } },
            {
              from: { file: { categories: 'test' } },
              allow: { to: { module: { origin: '*' } } },
            },
          ],
        },
      ],
    },
  });
}

// ── 도메인 패키지 ─────────────────────────────────────────────────────────────

/** 도메인 모듈 하나 — 폴더 `src/<type>`, 공개 API는 그 폴더의 `index.ts` */
export interface DomainModule {
  /** 모듈 이름 = `src` 아래 폴더 이름(명사) */
  type: string;
  /** 이 모듈이 (index.ts로) 쓸 수 있는 다른 도메인 모듈 — 목록에 있는 모듈 이름만 */
  allow?: string[];
  /** import할 수 있는 npm 모듈 */
  externals?: string[];
}

/** 도메인 `src` 바로 아래에 있어도 되는 폴더 — 테스트 도우미(`TEST_FILES`의 `src/test`). 모듈이 아니다 */
const DOMAIN_NON_MODULE_FOLDERS = ['test'];

/**
 * `src` 바로 아래의 폴더·파일과 모듈 목록이 어긋난 곳. 폴더는 모듈 목록과 같아야 하고(테스트 도우미 `test/`는 빼고), 소스 파일은
 * 배럴(`index.ts`) 하나다 — 목록에 없는 폴더는 배럴 element에 섞여 문(`index.ts`) 규칙 없이 열리고, 바로 아래 소스 파일은 모듈
 * 경계를 거치지 않는다. 모듈의 `allow`는 목록에 있는 다른 모듈만 가리킨다(오타는 아무것도 안 연 채 조용히 지나간다).
 */
export function moduleFolderProblems(
  folders: readonly string[],
  files: readonly string[],
  modules: readonly DomainModule[],
): string[] {
  const names = modules.map(module => module.type);
  const problems: string[] = [];
  for (const folder of folders) {
    if (
      !names.includes(folder) &&
      !DOMAIN_NON_MODULE_FOLDERS.includes(folder)
    ) {
      problems.push(`src/${folder}/ — 모듈 목록(domainLayers)에 없다`);
    }
  }
  for (const name of names) {
    if (!folders.includes(name)) {
      problems.push(`모듈 ${name} — src/${name}/ 폴더가 없다`);
    }
  }
  for (const file of files) {
    if (file !== 'index.ts') {
      problems.push(
        `src/${file} — src 바로 아래에는 배럴(index.ts)만 둔다. 규칙은 모듈 폴더에 둔다`,
      );
    }
  }
  for (const module of modules) {
    for (const target of module.allow ?? []) {
      if (target === module.type || !names.includes(target)) {
        problems.push(
          `모듈 ${module.type}의 allow: ${target} — 목록에 있는 다른 모듈만 적는다`,
        );
      }
    }
  }
  return problems;
}

/** `src` 바로 아래의 폴더(숨김 폴더 제외)와 소스 파일(테스트·선언 파일 제외) */
function domainSrcEntries(packageDir: string): {
  folders: string[];
  files: string[];
} {
  const entries = readdirSync(path.join(packageDir, 'src'), {
    withFileTypes: true,
  }).filter(entry => !entry.name.startsWith('.'));
  return {
    folders: entries
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name),
    files: entries
      .filter(
        entry =>
          entry.isFile() &&
          /\.tsx?$/.test(entry.name) &&
          !/\.(test|d)\.tsx?$/.test(entry.name),
      )
      .map(entry => entry.name),
  };
}

/**
 * 도메인 패키지의 레이어 설정 — 모듈마다 element 하나(공개 API = index.ts)와 배럴(src/index.ts). 설정을 읽을 때 `src`의
 * 폴더·파일과 `allow`가 모듈 목록과 맞는지 보고, 어긋나면 lint가 시작하지 않는다(`moduleFolderProblems`).
 */
export function domainLayers(
  packageDir: string,
  modules: readonly DomainModule[],
) {
  const { folders, files } = domainSrcEntries(packageDir);
  const problems = moduleFolderProblems(folders, files, modules);
  if (problems.length > 0) {
    throw new Error(
      `도메인 모듈 폴더가 목록과 다르다:\n${problems.join('\n')}`,
    );
  }
  return layers(packageDir, [
    ...modules.map((module): Layer => ({
      ...module,
      pattern: `src/${module.type}`,
      entry: 'index.ts',
    })),
    {
      type: 'barrel',
      pattern: 'src',
      allow: modules.map(module => module.type),
    },
  ]);
}

/**
 * 도메인은 불러오기만 해서 일어나는 일이 없다(ADR 0011) — 패키지가 `"sideEffects": false`로 번들러에 그렇게 알린다.
 * 그 전제를 지키는 규칙(허용 목록):
 * - 모듈 최상위 문장은 import·export와 변수·함수·타입 선언, 타입만인 `declare global`·`declare module`뿐이다.
 * - 클래스는 쓰지 않는다(선언·식 모두) — static 블록이 불러올 때 돈다. enum도 불러올 때 객체를 만든다.
 *   클래스는 클래스 규칙 하나만 알린다 — 최상위·내보내기 허용 목록에 클래스를 넣어 같은 코드에 두 번 알리지 않는다.
 * - 상수의 초기값을 즉시 실행 함수로 만들지 않는다.
 * 초기값 안에서 부르는 함수가 값을 만들기만 하는지(전역을 바꾸거나 등록하지 않는지)는 이 규칙이 못 본다.
 */
export const noTopLevelEffects: Linter.RulesRecord = {
  'no-restricted-syntax': [
    'error',
    {
      selector:
        'Program > :not(ImportDeclaration, ExportNamedDeclaration, ExportDefaultDeclaration, ExportAllDeclaration, VariableDeclaration, FunctionDeclaration, TSDeclareFunction, TSTypeAliasDeclaration, TSInterfaceDeclaration, TSModuleDeclaration[declare=true], ClassDeclaration)',
      message:
        '도메인 모듈의 최상위에는 선언만 둔다 — 패키지가 부작용 없는 코드로 알려진다(sideEffects: false). 실행할 일은 함수 안에 둔다.',
    },
    {
      selector:
        'Program > ExportNamedDeclaration > :not(VariableDeclaration, FunctionDeclaration, TSDeclareFunction, TSTypeAliasDeclaration, TSInterfaceDeclaration, ClassDeclaration, ExportSpecifier, Literal)',
      message:
        '도메인이 내보내는 것은 변수·함수·타입 선언만이다 — enum은 불러올 때 객체를 만든다(sideEffects: false).',
    },
    {
      selector:
        'Program > ExportDefaultDeclaration > :not(FunctionDeclaration, ClassDeclaration, Identifier)',
      message:
        '도메인이 기본으로 내보내는 것은 함수 선언이나 이미 선언한 이름뿐이다(sideEffects: false).',
    },
    {
      selector: 'ClassDeclaration, ClassExpression',
      message:
        '도메인은 클래스를 쓰지 않는다 — static 블록이 불러올 때 돈다(sideEffects: false). 규칙은 함수와 값으로 둔다(ADR 0001).',
    },
    {
      selector:
        ':matches(Program, Program > ExportNamedDeclaration) > VariableDeclaration > VariableDeclarator > CallExpression.init > :matches(ArrowFunctionExpression.callee, FunctionExpression.callee)',
      message:
        '상수의 초기값을 즉시 실행 함수로 만들지 않는다 — 불러올 때 돈다(sideEffects: false). 값을 만드는 함수를 따로 두고 부른다.',
    },
  ],
};
