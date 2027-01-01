# ts-monorepo-template

AI 에이전트가 작업해도 구조가 무너지지 않는 TypeScript 모노레포 템플릿.

지켜야 할 규칙을 문서에 적어 두는 대신 **lint·타입·테스트·git hook이 막게** 해 두었다. 사람이든 에이전트든 규칙을
잊어도 실행 경로가 막고, 규칙을 주석 한 줄로 끄거나 설정에서 지우면 그것도 테스트가 잡는다.

<!-- module:template:start -->

## 시작하기

1. GitHub에서 **Use this template → Create a new repository**, 또는

   ```sh
   gh repo create my-app --private --template <owner>/ts-monorepo-template --clone
   cd my-app
   ```

2. 초기화 — 필요 없는 모듈을 빼고, 이름을 바꾸고, 다시 설치한다

   ```sh
   pnpm install
   pnpm init:project my-app                      # 모듈마다 넣을지 묻는다
   pnpm init:project my-app --without=db,claude  # 묻지 않고 바로
   ```

   | 모듈     | 빼면 지워지는 것                                                                  |
   | -------- | --------------------------------------------------------------------------------- |
   | `api`    | `apps/api`, `contracts`·`api-client`·`http-client`, 관련 ADR (`db`도 함께 빠진다) |
   | `db`     | `apps/api`의 SqlClient·마이그레이션·SQL 저장소, PGlite 테스트, 관련 ADR           |
   | `claude` | Claude 워크플로(PR 코드 리뷰·`@claude` 멘션·CI 자동 수정), `.claude/`             |

   도메인·`lint-guardrails` 의존성(lint 규칙·코드 모양·tsconfig 프리셋)·ADR 색인·lefthook·CI는 늘 남는다. 의존성 자동화(Renovate·업그레이드 관문·
   주간 의존성 점검)는 이 템플릿 저장소 자신을 최신으로 유지하는 데만 쓰고, 초기화 때 늘 지워진다. 어떤 조합으로 시작해도 처음부터 검사가
   통과하는지는 이 템플릿의 CI(`template-init.yml`)가 조합마다 init을 돌려 확인한다. 초기화가 끝나면 이 절과 init
   스크립트는 지워진다.

3. 저장소 설정 — 템플릿으로 복사되지 않으니 새 저장소마다 한 번
   - **브랜치 보호**: `main`에 `Lint / Types / Tests` 체크를 필수로 건다.
   - **머지 설정**(CI 자동 수정이 GitHub 자동 머지를 쓴다, squash만):
     `gh repo edit --enable-auto-merge --enable-squash-merge --enable-merge-commit=false --enable-rebase-merge=false --delete-branch-on-merge`
   - **알림은 필요할 때만**: 저장소를 Watch하지 않으면(참여·멘션만) `attention.yml`·CI 자동 수정이 멘션할 때만 메일이 온다.
   - `README.md`를 프로젝트 소개로, `AGENTS.md`의 "목적"을 채운다.

<!-- module:template:end -->

## 무엇이 막히나

- 의존은 바깥 → 안쪽으로만(도메인은 프레임워크·I/O를 모른다) — eslint-plugin-boundaries, 허용 목록만
- 도메인은 명사마다 모듈 하나, 모듈 밖은 그 모듈의 `index.ts`로만 — `src` 아래 폴더가 모듈 목록과 다르면 lint가 시작하지 않는다
- 도메인 모듈 최상위에는 선언만(불러오기만 해서 일어나는 일이 없다, `sideEffects: false`) — `no-restricted-syntax` 허용 목록
- 규칙을 주석으로 끄지 못한다 — `noInlineConfig` + `eslint-comments/no-use`
- 타입 오류를 단언(`as`·`!`)이나 `@ts-expect-error`로 덮지 못한다(`as const`·`satisfies`는 된다) —
  `consistent-type-assertions`·`no-non-null-assertion`·`ban-ts-comment`
- 컴파일러가 확인하지 않는 타입 주장도 막힌다 — 타입 서술(`x is T`·`asserts x`), 확정 대입(`x!: T`), `declare` 필드. 공통 설정이
  정의하는 `local/no-type-predicate`·`local/no-definite-assignment-assertion`·`local/no-declare-field`
- 구현 없이 타입을 주장하는 선언도 막힌다 — 오버로드 시그니처, 앰비언트 값 선언(`declare const`·`declare function`, `declare global`
  안의 값), 선언 파일(`.d.ts`·`.d.mts` 등). `local/no-overload-signature`·`local/no-ambient-value`·`local/no-declaration-file`
- 스키마가 검사 없이 타입을 주장하지도 못한다 — `z.custom`, `z.any`, 타입 인자를 적은 `z.string<T>()`. zod에서 가져온 이름이면
  이름을 바꿔 가져와도 막힌다. `local/no-unchecked-schema`
- 바깥 입력(`JSON.parse`·`res.json()`)의 `any`를 타입 있는 자리로 흘리기, 기다리지 않은 promise, `'[object Object]'`로 찍히는
  문자열 — typescript-eslint의 타입 정보 규칙(`recommendedTypeChecked`), 모든 TS 파일(파일째 막히는 선언 파일은 뺀다)
- lint 설정이 실제로 막는지 — 공유 패키지 `lint-guardrails`의 가드 테스트가 위반을 넣어 확인한다(양성 대조 포함)
- 상대 경로 import 금지(`#/` 별칭·패키지 이름만) — `no-restricted-imports`
- 엄격 타입(`noUncheckedIndexedAccess`·`exactOptionalPropertyTypes` 등) — 공유 패키지의 프리셋 `lint-guardrails/tsconfig/base.json`
- 결정 기록(ADR) 색인이 AGENTS.md와 맞는다 — 테스트 + 커밋 hook
- 문서·주석에 백틱으로 적은 저장소 경로(`apps/`·`packages/`·`docs/` 등)가 실제로 있다 — 파일을 옮기면 가리키는 글이 낡지 않게, 테스트
- 문서·주석이 가리킨 결정("ADR 번호")이 있고 대체되지 않았다 — 결정을 대체하면 가리키는 글이 낡지 않게, 테스트
- 커밋 전 포매팅, 푸시 전 전체 검사 — lefthook

<!-- module:template:start -->

- tsconfig 프리셋의 엄격 플래그를 끄면(한 패키지의 tsconfig에서 덮어도) 가드 테스트의 컴파일 탐침이 실패한다 — 이 템플릿에서만.
  만든 저장소에는 가드 테스트가 남지 않는다(ADR 0026)

<!-- module:template:end -->

<!-- module:api:start -->

- API 계약의 모든 엔드포인트에 서버 구현이 있다 — 타입(`Handlers` mapped type)

<!-- module:api:end -->

## 구조

- `packages/domain` — 엔티티·순수 규칙(zod만 의존). 서버와 클라이언트가 같이 쓴다
- `lint-guardrails`(npm) — 공통 lint 규칙 + `layers()` 경계 헬퍼 + tsconfig 프리셋 + prettier 설정 + 가드 테스트. 템플릿 저장소의 packages/guardrails에서만 고치고, 만든 저장소는 의존성을 올려 받는다(ADR 0021·0029)
- `packages/docs-index` — `docs/adr` → AGENTS.md 결정 색인 생성·검사, 문서·주석이 가리키는 것(저장소 경로·ADR 번호) 검사
- `docs/adr` — 설계 결정 기록

<!-- module:claude:start -->

- `packages/ci-fix-guard` — CI 자동 수정 패치를 테스트 결과로 검사한다(패치 전후의 테스트 기록 비교)

<!-- module:claude:end -->

<!-- module:api:start -->

- `apps/api` — Hono 서버: application(유스케이스·포트) / infrastructure(어댑터) / interface(HTTP) / main(조립)
- `packages/contracts` — API 계약(경로·파라미터·응답 스키마), 서버와 클라이언트의 단일 출처
- `packages/api-client` — 계약으로 만든 타입 안전 클라이언트
- `packages/http-client` — fetch 래퍼(zod 검증·인터셉터·가드)

예시 도메인은 "할 일(task)" 하나로, 도메인 → 계약 → 유스케이스 → 저장소 → HTTP까지 모든 계층을 관통한다. 내 도메인으로
바꿀 때 이 흐름을 그대로 따라가면 된다.

<!-- module:api:end -->

UI 프레임워크와 스타일은 넣지 않았다 — 프로젝트마다 다시 고르는 부분이고, 들어 있으면 걷어내는 비용이 크다. 웹이든 CLI든
`apps/<이름>`을 만들고, 그 앱의 `eslint.config.mts`에서 `layers()`로 경계를 적는다.

## 명령

필요한 도구: `.tool-versions`의 Node·pnpm(mise·asdf 등).

- `pnpm turbo run lint check-types test` — 전체 검사(push 전 hook과 CI가 같은 것을 돈다)
- `pnpm lint:changed` — 고치는 동안 바뀐 파일만, 띄워 둔 ESLint로 lint한다(관문은 위의 전체 검사, ADR 0027)
- `pnpm docs:index` — ADR 색인을 AGENTS.md에 다시 쓴다
- `pnpm format` — prettier

<!-- module:api:start -->

- `pnpm dev` — API(Node 타입 제거 실행, watch) http://localhost:8787/api/v1/tasks

<!-- module:api:end -->

## 함께 오는 것

- **CI**(`.github/workflows/ci.yml`): lint·타입·테스트·스크립트 테스트·포맷.
- **사람이 볼 것**(`attention.yml`): 매일 아침 자동으로 처리하지 못한 것(멈춘 의존성 PR, 기본 브랜치 실패, TypeScript
  상한을 풀 때)을 이슈 하나에 모으고, **새 항목이 있을 때만** 저장소 주인을 @멘션한다. 저장소 알림을 "참여·멘션만"으로
  두면 사람이 필요한 날에만 메일이 온다. 멘션 대상은 저장소 변수 `ATTENTION_MENTION`으로 바꿀 수 있다.
- **에이전트 지침**: `AGENTS.md`(+ `CLAUDE.md` 링크).

<!-- module:claude:start -->

- **Claude 워크플로**(저장소 secret `CLAUDE_CODE_OAUTH_TOKEN` 필요, `claude setup-token`으로 발급):
  - `claude-code-review.yml` PR 코드 리뷰, `claude.yml` `@claude` 멘션 응답. 리뷰 프롬프트의 심각도 표기와 👍 판정 스텝이
    찾는 표기가 같은지는 `.github/scripts/review-markers.test.sh`가 본다(어긋나면 리뷰가 늘 통과로 판정된다)
  - `claude-ci-fix.yml` PR의 CI가 깨지면 고쳐서 자동 머지를 건다. 읽기 전용 Claude → LLM 없는 검사 → 코드를 실행하지
    않는 publish로 잡을 나누고, 앱·패키지의 src·scripts·루트 README에 이미 있는 파일의 수정만 받는다(설정·lint 규칙·
    에이전트 지침·결정 기록·CI는 거부). 패치 전후의 테스트 결과도 비교해, 돌던 테스트가 꺼지거나 실패한 테스트가 든 파일을
    고친 패치는 올리지 않는다.
    한 번만 시도하고, 못 고치면 멘션한다.
  - `claude-deps-audit.yml` 매주 전이 의존성 취약점을 pnpm의 `overrides`로 막고 죽은 override를 정리해 PR을 연다(자동 머지).
    저장소 설정 "Allow GitHub Actions to create and approve pull requests"가 켜져 있어야 한다.
  - 스킬(`.claude/skills/`, 외부 스킬은 각 폴더의 `SOURCE.md`에 출처)
  - 점검 에이전트(`.claude/agents/`, ADR 0022): `harness-steward`는 지침·lint·훅·`.claude/`가 코드와 어긋났는지,
    `debt-finder`는 기술부채와 갚을 순서를 찾는다. 제안 에이전트(ADR 0023) `feature-proposer`는 `feedback` 라벨 이슈를 근거로 기능을
    제안하고 글 시안을 붙인다. 셋 다 읽기 전용이고 근거가 붙은 후보만 낸다 — Claude Code 클라우드 예약 작업으로 돌리면(순서는
    `.claude/scheduled-audit.md`) 결과는 에이전트마다 이슈 하나에 쌓인다

<!-- module:claude:end -->
<!-- module:deps:start -->

- **Renovate**(`renovate.json`): 매일 아침 최신 버전으로 올린다. 릴리스 뒤 14일이 지난 버전만, 브랜치 보호의 필수
  체크가 초록이면 major까지 자동 머지한다. [Renovate 앱](https://github.com/apps/renovate)을 저장소에 설치하고
  자동 머지를 켜야 돈다(아래 저장소 설정).
- **업그레이드 관문**(`upgrade-gates.yml`, `upgrade-gates.json`): 생태계가 아직 못 따라온 새 버전(예: typescript-eslint가
  지원하지 않는 TypeScript)을 매일 찾아 막고, 따라오면 자동으로 푼다. 상한은 막는 패키지의 peer 범위로 계산하고, 새로
  막힌 것은 Claude가 정말 막히는지 검토한다. `renovate.json`의 관문 규칙은 생성물이다(`pnpm gates sync`).

<!-- module:deps:end -->

## 결정 기록

왜 이렇게 되어 있는지는 [`docs/adr/`](docs/adr)에 있다.

## 라이선스

[MIT](LICENSE). 템플릿으로 만든 프로젝트의 라이선스는 자유롭게 정하되, 템플릿에서 온 코드의 저작권 표시(`LICENSE`)는
남긴다.

<!-- module:claude:start -->

`.claude/skills/`의 외부 스킬은 각 폴더의 `SOURCE.md`·`LICENSE`에 원래 라이선스가 있다.

<!-- module:claude:end -->
