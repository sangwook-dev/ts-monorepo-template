---
date: 2026-12-14
status: accepted
---

# 검사 없이 출력 타입을 주장하는 zod 스키마(`z.custom`·`z.any`·`z.string<T>()`)도 lint로 막는다

## 결정

- 공통 설정(`base`)이 zod 스키마 셋을 막는다 — `local/no-unchecked-schema`. ADR 0016·0018과 같이 테스트 파일도 예외가 아니다.
  - `z.custom` — 타입 인자를 적든(`z.custom<T>()`), 검사 함수를 주든(`z.custom<T>(fn)`), 아무것도 적지 않든.
  - `z.any`.
  - 타입 인자를 적어 부른 `z.string<T>()`. 타입 인자 없는 `z.string()`은 된다.
- 고른 기준은 하나다: 스키마의 출력 타입이 any이거나, 인자에 묶이지 않은 타입 매개변수다(호출자가 적는 대로 출력 타입이 된다).
  zod 4.6.7의 선언 파일(`v4/classic`·`v4/mini`)에서 내보낸 함수를 이 기준으로 훑으면 셋이 남는다(확인 2026-12-14).
  `z.coerce.string<T>()` 같은 coerce의 타입 인자도 인자에 묶이지 않지만 입력 타입이라 들지 않는다. 스키마 메서드에서는
  `.brand<T>()`만 맞는데, 검사를 통과한 값에 표를 붙이는 것이라 들지 않는다.
- 막히면 모양을 스키마로 적는다 — 객체는 `z.object`, 값의 목록은 `z.enum`·`z.literal`, 문자열의 꼴은 `z.templateLiteral`·
  `.regex()`, 클래스 인스턴스는 `z.instanceof`. 모양을 모르는 값은 `z.unknown()`으로 받아 쓰는 곳에서 좁힌다.
- 이름(`z`)이 아니라 가져온 경로로 가린다. zod(`zod`와 그 하위 경로 — `zod/mini`·`zod/v4`·`zod/v3` …)에서 가져온 이름에 막는
  이름을 직접 적은 꼴을 본다: 가져오기(`import { custom }`·`import { custom as c }`), 멤버(`z.custom`·`z['custom']`·
  `ns.z.custom`·`ns.default.custom`), 풀어 꺼내기(`const { custom } = z`). 가져올 때 이름을 바꾸거나(`import { z as y }`) 이름
  공간·기본 가져오기로 받아도 같다.
- 보는 것은 zod 이름 공간 바로 아래의 이름이다. 이름 공간 아래의 다른 묶음은 따라가지 않는다 — `z.coerce.string<T>()`는
  통과한다.
- 셀렉터 하나(`bannedSyntax`)가 아니라 스코프를 보는 규칙이다. 규칙 이름이 따로인 이유(ADR 0018)와 예외를 여는 방법(ADR 0007)은
  다른 `local/…` 규칙과 같다.
- 가드 테스트(`guards.test.mts`)가 꼴마다 막히는지, 테스트 파일에서도 막히는지, 통과해야 하는 것(모양을 적은 스키마,
  `z.unknown()`, 타입 인자 없는 `z.string()`, coerce의 타입 인자, 같은 이름의 스키마 필드와 다른 객체의 멤버, zod에서 가져오지
  않은 `z`)이 통과하는지 본다.
- 못 보는 것 — 리뷰가 본다:
  - zod 이름 공간을 다른 이름에 담거나 넘긴 뒤 쓰는 것(`const y = z; y.custom<T>()`), 이름을 계산해서 꺼내는 것(`z[key]`)
  - 풀어 꺼낸 `string`을 타입 인자와 함께 부르는 것(`const { string } = z; string<T>()`) — 풀어 꺼낼 때는 어떻게 쓰든 막는
    이름(`custom`·`any`)만 본다
  - 다른 모듈을 거쳐 온 zod — `export { z } from 'zod'`를 둔 자기 모듈, zod를 다시 내보내는 다른 패키지
  - 실행 중에 가져온 zod(`await import('zod')`) — `import` 선언만 본다
  - zod 내부 API로 같은 스키마를 만드는 것(`z.core._custom`·`new z.ZodCustom(…)`)
  - zod가 판을 올리며 같은 기준에 맞는 함수를 새로 내보내는 것 — 목록은 zod 4.6.7에서 뽑았고 저절로 늘지 않는다

## 이유

ADR 0018이 타입 서술을 막으며 남긴 길이 "바깥 입력은 스키마(zod)로 파싱한다"다. 스키마가 검사 없이 타입을 주장할 수 있으면 그 길이
단언과 같아진다. 단언(`as`)·타입 서술·오버로드를 막은 뒤에는 `z.custom<T>()`가 타입 오류를 지우는 가장 싼 길이다 — 한 줄이고,
lint와 tsc를 통과하고, `parse`가 돌려주는 값의 타입은 `T`다.

- `z.custom<T>()`는 검사 함수를 주지 않으면 무엇이든 통과시킨다(구현이 `fn ?? (() => true)`다). zod 문서도 검사를 하지 않으며
  위험하다고 적는다. 검사 함수를 줘도 같다. 받는 함수의 타입이 `(data: unknown) => unknown`이라 그 함수가 `T`를 확인하는지는
  컴파일러가 보지 않는다. 손으로 적은 타입 서술과 같고(ADR 0018), 확인하는 함수와 확인하지 않는 함수를 lint는 가르지 못하므로
  모두 막는다. 타입 인자를 적지 않아도 타입 주석에서 받는다(`const User: z.ZodType<User, User> = z.custom()`이 컴파일된다).
- `z.any()`는 출력이 any다. 그 값을 any로 받아 흘리는 쪽은 타입 정보 규칙(ADR 0019)이 보지만, 스키마에 타입 주석을 붙이는 쪽은
  보지 못한다. `const User: z.ZodType<User> = z.any()`가 컴파일되고 `User.parse(x)`의 타입은 `User`다. zod 문서도
  `z.any() satisfies z.ZodType<Player>`가 오류 없이 통과한다고 적는다.
- `z.string<T>()`는 `z.string()`과 같은 스키마를 만들면서 반환 타입만 `$ZodType<T, T>`로 적은 오버로드다.
  `z.string<'todo' | 'done'>()`은 어떤 문자열이든 통과시키고 출력 타입은 `'todo' | 'done'`이다.

켜기 전에 넣어 확인했다(TS 6.0.3·zod 4.6.7, 2026-12-14). 위 꼴을 도메인 파일에 넣으면 lint는 0건이고 tsc도 통과한다. 실행하면
`z.custom().parse(42)`가 42를, `z.any().parse(42)`가 42를, `z.parse(z.string<'todo' | 'done'>(), 'zzz')`가 `'zzz'`를 돌려준다.

`z.any`·`z.string<T>()`를 `z.custom`과 함께 막는 것은 ADR 0018이 확정 대입과 `declare` 필드를 함께 막은 것과 같다. 하나만 막으면
이름 하나만 바꿔 같은 길이 열린다. 잃는 것은 없다. `z.unknown()`이 `z.any()`와 같은 값을 받으면서 출력만 unknown이고, 이 템플릿과
첫 소비 저장소에서 셋 다 0건이었다(고친 코드 없이 켰다).

이름이 아니라 가져온 경로로 가리는 것은 셀렉터로는 가져온 경로를 따라갈 수 없어서다. `z.custom`이라는 이름으로 막으면
`import { z as y }`, `import * as ns`, `import { custom }`이 그대로 통과한다. 반대로 받는 쪽을 가리지 않고 `.custom`을 막으면
zod가 아닌 객체의 멤버까지 걸린다. 스코프가 주는 참조를 따라가면 둘 다 없다.

거기서 끊은 이유: 막는 이름을 zod에서 가져온 이름 옆에 글자로 적은 꼴까지만 본다. 이름 공간을 다른 변수에 담는 것부터는 값이
어디로 흐르는지를 따라가야 하고, 그것을 문법의 꼴로 쫓으면 끝이 없다. 남은 길은 모두 두 단계가 필요하고 막는 이름이 코드에 글자로
남아 리뷰에서 보인다.

<!-- module:claude:start -->

문법의 꼴을 쫓는 일이 끝이 없다는 것은 CI 자동 수정 패치가 테스트를 끄는 꼴을 문자열로 막을 때 겪었다(ADR 0017).

<!-- module:claude:end -->

출처(확인 2026-12-14):

- zod 4.6.7 문서 "Custom" — 검사 함수를 주지 않으면 어떤 값이든 받는다, `z.custom<{ arg: string }>(); // performs no validation`.
  "Matching an existing type" — `z.any() satisfies z.ZodType<Player>; // ✅ no error`. "Customizing the input type" — coerce의 타입
  인자는 입력 타입이다:
  https://raw.githubusercontent.com/colinhacks/zod/v4.6.7/packages/docs/content/api.mdx
- zod 4.6.7 소스 — `custom<O>(fn?: (data: unknown) => unknown, …): ZodCustom<O, O>`와 그 본문의 `fn ?? (() => true)`,
  `string<T extends string>(…): core.$ZodType<T, T>` 오버로드, `any(): ZodAny`:
  https://raw.githubusercontent.com/colinhacks/zod/v4.6.7/packages/zod/src/v4/classic/schemas.ts
