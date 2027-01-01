---
date: 2026-12-14
status: accepted
---

# return 뒤의 코드를 tsc 오류로 보고, tsconfig 프리셋의 엄격 플래그는 템플릿의 가드 테스트가 컴파일 탐침으로 지킨다

## 결정

- 프리셋(`lint-guardrails/tsconfig/base.json`)에 `allowUnreachableCode: false`를 더한다. `return`·`throw` 뒤의 코드가 tsc 오류다.
- 가드 테스트(`lint-guardrails`의 `guards.test.mts`)가 프리셋의 플래그마다 "그 플래그가 막는 코드"를 컴파일해 tsc 오류 코드를 본다.
  - 프로젝트(루트와 패키지의 `tsconfig.json` — `check-types`가 읽는 것)마다, 그 프로젝트가 실제로 받는 옵션으로 컴파일한다.
    프리셋에서 끄면 모든 프로젝트에서, 한 패키지의 tsconfig에서 덮으면 그 프로젝트에서 실패한다.
  - 플래그 목록을 테스트에 다시 적지 않는다. 출처는 프리셋 하나다.
  - 탐침은 디스크에 쓰지 않는다(컴파일러 호스트에 내용만 넘긴다).
- 탐침을 두는 플래그: `strict`(null 넣기와 타입 없는 매개변수로 본다), `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `noImplicitOverride`, `noUncheckedSideEffectImports`, `moduleDetection: force`, `allowUnreachableCode: false`, 그리고
  `verbatimModuleSyntax`·`isolatedModules`의 짝(타입을 `type` 없이 다시 내보내기).
- 탐침을 두지 않는 것 — 꺼도 lint가 같은 코드를 막는다(확인):
  - `noFallthroughCasesInSwitch` — `no-fallthrough`.
  - `verbatimModuleSyntax`·`isolatedModules` 가운데 하나만 끄는 것 — 타입 다시 내보내기는 남은 하나가, `type` 없는 타입 import는
    `consistent-type-imports`가 막는다. 둘 다 끄면 탐침이 실패한다.
- 이 가드는 템플릿에만 있다. 가드 테스트가 든 packages/guardrails는 만든 저장소에서 지워지므로(ADR 0021), 만든 저장소에는
  프리셋만 남고 프리셋을 지키는 테스트는 남지 않는다.

## 이유

프리셋의 플래그는 하나씩 꺼도 아무것도 실패하지 않았다. 2026-12-14에 플래그를 하나씩 `false`로 바꾸거나 지우고 전체 `check-types`와
`lint`(패키지 18개 작업과 도구 파일)를 돌렸다.

| 바꾼 것                                                                                                   | tsc         | lint |
| --------------------------------------------------------------------------------------------------------- | ----------- | ---- |
| `noUncheckedIndexedAccess`·`exactOptionalPropertyTypes`·`noImplicitOverride`·`noFallthroughCasesInSwitch` | 0           | 0    |
| `verbatimModuleSyntax`·`isolatedModules`·`noUncheckedSideEffectImports`, `moduleDetection` 지움           | 0           | 0    |
| `strict`                                                                                                  | TS5052 10건 | 3    |

`strict`만 시끄러운 것도 `exactOptionalPropertyTypes`가 `strictNullChecks` 없이는 쓸 수 없다는 옵션 오류(TS5052) 덕이다. 지금 코드가
그 플래그에 걸리는 꼴을 쓰지 않으면, 꺼도 지금 코드는 그대로 통과한다. 플래그가 지키는 것은 앞으로 들어올 코드다. 그래서 지금
코드가 아니라 탐침으로 본다.

플래그 목록을 테스트에 고정하지 않는 것은 출처가 둘이 되기 때문이다. 목록을 맞춰 보는 테스트는 프리셋에 플래그를 더할 때마다 같이
고쳐야 하고, 값이 `true`인지만 보므로 다른 tsconfig가 덮어쓴 것을 못 본다. 컴파일해 보는 쪽은 그 프로젝트에 실제로 걸린 옵션의
결과를 본다.

탐침을 넣은 뒤 같은 변경을 다시 넣었다. 플래그 하나를 끄면 그 플래그의 탐침만 프로젝트 10개에서 실패하고, 한 패키지의 tsconfig에서만
`noUncheckedIndexedAccess`를 끄면 그 프로젝트의 탐침 하나만 실패한다(그때 그 패키지의 tsc·lint는 통과한다).

`allowUnreachableCode`: typescript-eslint는 TS 파일에서 `no-unreachable`을 끄고 tsc의 7027에 맡긴다. 그런데 TS는 이 옵션을 적지
않으면 에디터에 경고만 주고 오류를 내지 않는다. 그래서 `return` 뒤에 코드를 둔 함수가 lint와 tsc를 모두 통과했다(넣어서 확인). 켤 때
0건이었다.

비용: 테스트 101개(프로젝트 10개 × 탐침 9개와 양성 대조), 약 4초.

출처(확인 2026-12-14):

- typescript-eslint 8.72.2 `eslint-recommended` — `'no-unreachable': 'off', // ts(7027)`:
  https://raw.githubusercontent.com/typescript-eslint/typescript-eslint/v8.72.2/packages/eslint-plugin/src/configs/eslint-recommended-raw.ts
- TSConfig 레퍼런스 `allowUnreachableCode` — 적지 않으면(기본) 에디터에 경고로 제안하고, `false`면 컴파일 오류다:
  https://raw.githubusercontent.com/microsoft/TypeScript-Website/v2/packages/tsconfig-reference/copy/en/options/allowUnreachableCode.md
