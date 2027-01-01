# lint-guardrails

규칙을 문서가 아니라 lint로 강제하는 공통 ESLint 설정과, 함께 쓰는 prettier 설정·tsconfig 프리셋이다. 결정과 이유는
[ts-monorepo-template의 ADR](https://github.com/sangwook-dev/ts-monorepo-template/tree/main/docs/adr)에 있다.

- `base` — 타입 오류를 덮는 문법(단언·타입 서술·확정 대입·오버로드·앰비언트 선언·`@ts-expect-error`·인라인 eslint 주석)과
  검사 없이 타입을 주장하는 zod 스키마(`z.custom`·`z.any`·`z.string<T>()`) 금지, 타입 정보를 쓰는 규칙, 상대 경로 import 금지
- `layers(packageDir, list)` — 폴더 단위 레이어 경계(기본 금지, 허용만 나열)
- `domainLayers(packageDir, modules)`·`noTopLevelEffects` — 명사 모듈 도메인과 부작용 없는 코드
- `lint-guardrails/prettier` — 공통 코드 모양, `lint-guardrails/tsconfig/base.json`·`lib.json` — 엄격 플래그를 켠 tsconfig 프리셋(아래
  "prettier와 tsconfig")
- 명령 `lint-guardrails-changed` — 고치는 동안 바뀐 파일만, 띄워 둔 ESLint로 lint한다(아래 "바뀐 파일만 lint하기")

## 쓰기

배포 판은 JS(`dist/index.mjs`)와 타입(`dist/index.d.mts`)이라 설정 파일은 JS·TS 어느 쪽이든 된다. 설정 파일을 TypeScript(`eslint.config.ts`)로 쓰면 ESLint가 그것을 읽을 `jiti`가 필요하다.

```ts
// eslint.config.ts
import { base, layers } from 'lint-guardrails';

export default [
  ...base,
  ...layers(import.meta.dirname, [
    { type: 'domain', pattern: 'src/domain' },
    { type: 'ui', pattern: 'src/ui', allow: ['domain'] },
  ]),
];
```

저장소마다 다른 것(레이어·모듈 표)은 그 저장소의 설정 파일에 둔다. 공통 규칙은 끄거나 느슨하게 하지 않는다 — 맞지 않으면 이
패키지에서 고친다. 저장소가 공통 규칙보다 엄격하게 새로 정한 규칙은 그 저장소 설정의 표 하나에 모아 `base` 뒤에 건다(저장소가 새로
정한 규칙이 이긴다):

```ts
import type { Linter } from 'eslint';
import { defineConfig } from 'eslint/config';
import { base } from 'lint-guardrails';
import tseslint from 'typescript-eslint';

// 공통 규칙보다 엄격하게 새로 정한 규칙 — base 뒤에 건다
const STRICTER_THAN_SHARED = {
  // 옵션까지 적는다 — 심각도만 적으면 ESLint가 base의 옵션(`_` 이름 허용)을 그대로 둔다
  '@typescript-eslint/no-unused-vars': ['error', {}],
} satisfies Linter.RulesRecord;

// extends는 defineConfig 안에서만 풀린다
export default defineConfig([
  // 더 엄격한 프리셋(typescript-eslint의 strictTypeChecked·stylisticTypeChecked)은 base 앞에 둔다 — 뒤에 두면 프리셋이 base가
  // 고른 옵션을 프리셋 값으로 되돌린다(strict는 `@ts-expect-error` 금지, stylistic은 단언 금지). base가 타입 정보를 켜는 파일(선언 파일을 뺀 TS)로 범위를 맞춘다 — 범위 없이
  // 펼치면 JS 파일·선언 파일에도 타입 정보 규칙이 켜져 lint가 멈춘다
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    ignores: ['**/*.d.{ts,mts,cts}', '**/*.d.*.ts'],
    extends: [tseslint.configs.strictTypeChecked],
  },
  ...base,
  { rules: STRICTER_THAN_SHARED },
]);
```

## prettier와 tsconfig

저장소에 `.prettierrc`를 두지 않고 `package.json`에 이름만 적는다. prettier는 3.4 이상을 쓴다 — Node 26에서 돌려 보니
3.3.3은 경고만 내고 기본 모양으로 맞췄고 3.4.2부터 이 설정을 읽었다(2027-01-01 확인).

```json
{ "prettier": "lint-guardrails/prettier" }
```

고칠 것이 있으면 `package.json`의 `prettier`를 지우고, 대신 `prettier.config.mjs`에서 펼쳐 덮는다. 둘 다 두면 prettier는
`package.json`만 읽고 덮은 것을 조용히 무시한다.

```js
// prettier.config.mjs
import shared from 'lint-guardrails/prettier';

export default {
  ...shared,
  overrides: [{ files: '*.md', options: { proseWrap: 'never' } }],
};
```

tsconfig는 프리셋을 상속하고, 런타임 타입(`types`)과 그 저장소만의 것만 적는다. TypeScript 6 기준이고, `include`의 기본은 상속한
tsconfig 옆의 `src`다. `eslint.config.ts`처럼 `src` 밖에 있는 TS 파일은 `include`에 적는다 — 어느 tsconfig에도 없는 파일은 lint가
파싱 오류로 멈춘다.

```json
{
  "extends": "lint-guardrails/tsconfig/base.json",
  "compilerOptions": { "types": ["node"] },
  "include": ["src", "eslint.config.ts"]
}
```

## 바뀐 파일만 lint하기

```json
{ "scripts": { "lint:changed": "lint-guardrails-changed" } }
```

`pnpm lint:changed`는 git이 보는 바뀐 파일(고친 것·새 것·옮긴 뒤의 이름)만 lint한다. ESLint를 저장소마다 하나 띄워 두고 다음
호출부터 그것을 써서, 타입 정보 규칙이 있어도 파일 몇 개는 1초 안에 끝난다. 30분 동안 쓰지 않으면 꺼지고, HEAD나 설정 입력
(`tsconfig*.json`·`package.json`·`pnpm-lock.yaml`·`eslint/` 폴더, `eslint.config.*`에서 import로 닿는 저장소 안의 파일)이 바뀌면
다시 띄운다. 기본은 오류만 실패로 센다 — 전체 lint에 `--max-warnings 0`을 쓰면 여기에도 같은 값을 준다. `--restart`로 새로 띄우고
`--stop`으로 끈다. gitignore된 생성 파일을 다시 만들었으면 `--restart`한다 — 서버는 git이 보는 바뀐 파일만 다시 연다.

편집 루프용이다. 바뀐 타입이 다른 파일에 만든 위반은 보지 못하므로 관문(pre-push·CI)은 전체 lint로 둔다(ADR 0027).
