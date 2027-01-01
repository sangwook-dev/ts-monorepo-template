---
date: 2027-01-01
status: accepted
---

# 코드 모양(prettier)과 tsconfig 프리셋도 lint-guardrails가 나눠 주고, 저장소에는 복사본 대신 이름만 적는다

## 결정

- prettier 설정은 `lint-guardrails/prettier`, tsconfig 프리셋은 `lint-guardrails/tsconfig/base.json`·`lint-guardrails/tsconfig/lib.json`이다. 템플릿 안에서도 같은 이름으로 쓴다.
- 저장소에는 `.prettierrc.json`과 tsconfig 프리셋 패키지를 두지 않는다. `package.json`에 `"prettier": "lint-guardrails/prettier"`, tsconfig에 `"extends": "lint-guardrails/tsconfig/base.json"`만 적는다.
- 저장소마다 다른 것은 공유 설정을 펼친 `prettier.config.mjs`나 그 저장소의 tsconfig에 다른 것만 적는다. `prettier.config.mjs`를 두면 `package.json`의 `prettier`는 지운다 — 둘 다 있으면 prettier는 `package.json`만 읽는다(https://prettier.io/docs/configuration, 2027-01-01 확인).
- 프리셋에 플래그를 더하거나 모양을 바꾸면 통과하던 저장소가 실패할 수 있으니 가운데 판을 올린다(ADR 0021의 버전 규칙과 같다).
- 나누지 않는 것: `.gitignore`·`.prettierignore`·`.tool-versions`는 다른 파일을 불러오지 못하고, `lefthook.yml`은 저장소마다 돌리는 검사가 다르다.

## 이유

- 같은 `.prettierrc.json`이 여러 저장소에 글자까지 똑같이 복사되어 있었고, tsconfig 프리셋은 템플릿으로 만든 저장소마다 패키지째 복사되었다(2027-01-01 확인). lint 규칙을 나눠 쓰기 전과 같은 문제다(ADR 0021).
- 새 패키지를 만들지 않는다. 쓰는 저장소가 이미 모두 `lint-guardrails`에 의존하고, 이름에 도구를 넣지 않아서(ADR 0021) 함께 담아도 이름이 맞다.
- prettier는 `package.json`에 적은 이름의 설정을 불러오고, 바꿀 때는 펼쳐서 덮으라고 안내한다(https://prettier.io/docs/sharing-configurations, 2027-01-01 확인). 문서에는 패키지의 하위 경로 이야기가 없어서, 이름이 실제로 풀리는지는 가드 테스트와 템플릿 CI의 `init` 검사(배포될 tarball로 만든 저장소에서 모양과 타입을 본다)가 지킨다.
