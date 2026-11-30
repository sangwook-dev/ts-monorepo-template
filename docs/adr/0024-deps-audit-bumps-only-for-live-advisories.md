---
date: 2026-11-30
status: accepted
---

# 의존성 점검 봇은 지금 걸린 취약점을 풀 때만 버전을 올리고, override를 지우려고 버전을 당겨 오지 않는다

## 결정

- `claude-deps-audit.yml`이 버전(package.json·catalog 범위, lockfile 해석)을 올리는 것은 지금 `pnpm audit`에 걸린 advisory를
  풀 때뿐이다. 임시 override 트릭도 그때만 쓴다.
- override는 죽었을 때만 지운다 — 빼고 `pnpm install --lockfile-only`를 돌려도 lockfile 맨 위 `overrides:` 블록 말고는 해석이
  하나도 바뀌지 않을 때. 설정 주석의 "지울 조건"이 레지스트리에서 충족됐어도 lockfile이 아직 옛 판이면 그대로 두고, 요약에만 남긴다.
- 버전을 따라가는 것은 Renovate다(0008). Renovate가 lockfile을 올리면 다음 점검에서 그 override는 죽은 것으로 드러나 지워진다.

## 이유

- 2026-11-30 점검이 `minimatch@10` override를 지우려고 typescript-eslint를 8.72.2 → 8.74.0으로 올렸다. override가 이미 advisory를
  막고 있어 `pnpm audit`은 0건이었다 — 보안상 이유가 없는 버전 승급이었고, 8.74.0은 나온 지 7일이라 Renovate의 14일 대기(0008)를
  건너뛰었다. 정리하는 일이 공급망 보수(0006)를 우회하는 길이 되면 안 된다.
- 같은 승급이 lockfile에 레지스트리 패키지의 peer 선언(`'@typescript/native': npm:typescript@…`)을 새로 들여와 패치 검사
  (`publish-bot-pr.sh`)가 `npm:` 스펙으로 거부했다. 검사는 그대로 둔다 — Renovate가 그 판을 먼저 올리면 봇의 패치에는 그 줄이 새로
  들어오지 않는다.
