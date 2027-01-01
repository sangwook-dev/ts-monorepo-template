# AGENTS.md

이 파일이 **유일한** 에이전트 지침 파일이고, 루트 `CLAUDE.md`는 이 파일을 가리키는 심볼릭 링크다(지우지 않는다).
여기에는 **코드·설정에서 읽을 수 없는 것**(결정과 이유, 외부 사실, 주의점)만 둔다. 구조·명령·버전·구현 현황은
코드가 출처다. 함수 동작과 비즈니스 규칙은 주석이 아니라 테스트(이름 + 단언)로 남긴다.

## 목적

<!-- 이 프로젝트가 무엇을 위한 것인지 한두 문장. 템플릿에서 만든 직후에 채운다. -->

## 원칙

- **규칙은 실행 경로에 둔다.** 지켜야 할 규칙은 lint·타입·테스트·hook으로 막고, 막을 수 없는 것만 여기 적는다.
- **우회하지 않는다.** lint·타입 오류는 덮지 않고 고친다. 덮는 문법(단언·타입 서술·확정 대입·오버로드·앰비언트 선언·
  `@ts-expect-error`·인라인 eslint 주석)과 검사 없이 타입을 주장하는 스키마(`z.custom`·`z.any`·`z.string<T>()`)는 lint가 막는다
  (ADR 0007·0016·0018·0020·0025) — lint가 못 막는 길(규칙 끄기·강등, 전역 인터페이스 보강으로 타입 속이기)도 같은 우회다. 예외가
  꼭 필요하면 설정 파일에 좁은 범위와 이유를 적고 PR에서 드러낸다.
- **고치는 동안은 `pnpm lint:changed`, 끝내기 전에는 전체 lint.** 바뀐 파일만 띄워 둔 ESLint로 본다 — 바뀐 타입이 다른
  파일에 만든 위반은 전체 lint만 본다(ADR 0027).
- **출처 없는 외부 사실 금지.** 버전 지원·한도 같은 외부 사실에는 출처 URL과 확인 날짜를 붙인다.

## 설계 결정

결정과 이유는 `docs/adr/`에 한 결정에 한 파일로 있다(형식·추가 방법은 `docs/adr/README.md`). 작업 전에 관련 결정을 읽고,
새로 정한 것은 ADR로 남긴다. 아래 색인은 `pnpm docs:index`가 생성한다 — 손으로 고치지 않는다.

<!-- adr-index:start -->

- [0001](docs/adr/0001-layers-enforced-by-lint.md) 계층 구조(DDD + 클린 아키텍처)를 문서가 아니라 lint로 강제한다
- [0002](docs/adr/0002-contract-first-api.md) API는 계약 우선, 경로는 /api/v1
- [0003](docs/adr/0003-hono-runtime-neutral.md) HTTP는 Hono, 실행 환경은 조립 지점에서만 고른다
- [0004](docs/adr/0004-portable-sql.md) DB는 SqlClient 포트 뒤에, SQL은 SQLite·Postgres 공통 부분만
- [0005](docs/adr/0005-shared-domain-engine.md) 클라이언트는 여럿, 규칙과 계산은 공유 도메인에만
- [0006](docs/adr/0006-toolchain-and-supply-chain.md) 도구 버전 제약과 공급망 보수
- [0007](docs/adr/0007-rules-only-in-config.md) 규칙은 설정 파일에서만 바꾼다: 인라인 eslint 주석 금지
- ~~[0008](docs/adr/0008-automated-dependency-updates.md) 의존성은 Renovate가 늘 최신으로 따라간다~~ → 0028
- [0009](docs/adr/0009-upgrade-gates.md) 생태계가 못 따라온 새 버전은 관문으로 막고, 따라오면 자동으로 푼다
- [0010](docs/adr/0010-domain-modules-by-noun.md) 계산의 자리는 쓰는 곳의 수가 아니라 어느 명사의 규칙인가로 정한다
- [0011](docs/adr/0011-domain-side-effect-free.md) 도메인은 불러오기만 해서 일어나는 일이 없다
- [0012](docs/adr/0012-feature-screen-folders.md) 화면 앱의 기능 폴더는 화면 단위 하위 폴더로 나누고, 둘 이상의 화면이 쓰는 것은 common에 둔다
- [0013](docs/adr/0013-app-folder-by-job.md) 화면 앱의 app 폴더는 하는 일로 나눈다
- [0014](docs/adr/0014-flat-single-door-folders.md) 한 가지 일을 하고 문 하나로만 들어오는 작은 폴더는 하위 폴더로 나누지 않는다
- [0015](docs/adr/0015-file-suffix-dictionary.md) 화면 앱의 파일 접미사는 한 가지 일을 말한다
- [0016](docs/adr/0016-no-type-escape-hatches.md) 타입 오류를 단언(`as`·`!`)이나 `@ts-expect-error`로 덮지 못하게 lint로 막는다
- [0017](docs/adr/0017-ci-fix-checked-by-test-results.md) CI 자동 수정 패치는 테스트 결과로도 검사한다: 돌던 테스트는 계속 돌고, 실패한 테스트의 파일은 고치지 않는다
- [0018](docs/adr/0018-unchecked-type-claims.md) 타입 서술(`x is T`·`asserts x`)·확정 대입(`x!: T`)·`declare` 필드도 lint로 막는다
- [0019](docs/adr/0019-type-checked-lint-everywhere.md) 타입 정보를 쓰는 lint 규칙(any 흘리기·기다리지 않은 promise 등)을 공통 설정에서 모든 TS 파일에 켠다
- [0020](docs/adr/0020-declarations-without-implementation.md) 오버로드 시그니처·앰비언트 값 선언(`declare`)·`.d.ts`도 lint로 막는다
- [0021](docs/adr/0021-shared-guardrails-package.md) 공통 lint 규칙은 npm 패키지 lint-guardrails 하나로 배포하고, 템플릿으로 만든 저장소도 복사본 대신 그 패키지에 의존한다
- [0022](docs/adr/0022-scheduled-read-only-audits.md) 하네스와 기술부채는 읽기 전용 에이전트가 정기적으로 점검해 이슈 하나에 쌓고, 고칠 것은 사람이 고른다
- [0023](docs/adr/0023-feature-proposals-from-feedback-issues.md) 기능 제안은 `feedback` 라벨 이슈만 근거로 읽기 전용 에이전트가 내고, 화면 시안은 사람이 고른 제안만 만든다
- [0024](docs/adr/0024-deps-audit-bumps-only-for-live-advisories.md) 의존성 점검 봇은 지금 걸린 취약점을 풀 때만 버전을 올리고, override를 지우려고 버전을 당겨 오지 않는다
- [0025](docs/adr/0025-unchecked-zod-schemas.md) 검사 없이 출력 타입을 주장하는 zod 스키마(`z.custom`·`z.any`·`z.string<T>()`)도 lint로 막는다
- [0026](docs/adr/0026-type-flags-guarded-by-compile-probes.md) return 뒤의 코드를 tsc 오류로 보고, tsconfig 프리셋의 엄격 플래그는 템플릿의 가드 테스트가 컴파일 탐침으로 지킨다
- [0027](docs/adr/0027-changed-files-lint-for-edit-loop.md) 고치는 동안은 띄워 둔 ESLint로 바뀐 파일만 보고, 관문은 전체 lint로 둔다
- [0028](docs/adr/0028-claude-code-action-automerged-too.md) 의존성은 Renovate가 늘 최신으로 따라가고, anthropics/claude-code-action도 예외 없이 자동 머지한다
- [0029](docs/adr/0029-shared-format-and-tsconfig.md) 코드 모양(prettier)과 tsconfig 프리셋도 lint-guardrails가 나눠 주고, 저장소에는 복사본 대신 이름만 적는다

<!-- adr-index:end -->

## 외부 설정

- `main` 브랜치 보호에 `Lint / Types / Tests` 체크가 필수로 걸려 있어야 한다(저장소 설정 — 코드로 복사되지 않는다).

<!-- module:claude:start -->

- Claude 워크플로(`.github/workflows/claude*.yml`)는 저장소 secret `CLAUDE_CODE_OAUTH_TOKEN`이 있어야 돈다
  (`claude setup-token`이 만드는 토큰, 유효 기간이 있다). 발급일: (YYYY-MM-DD)

<!-- module:claude:end -->
<!-- module:deps:start -->

- Renovate는 GitHub App(https://github.com/apps/renovate)을 이 저장소에 설치해야 돈다.

<!-- module:deps:end -->
