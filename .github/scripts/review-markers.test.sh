#!/usr/bin/env bash
# claude-code-review.yml의 리뷰 프롬프트와 판정 스텝이 같은 심각도 표기를 쓰는지 본다(CI의 Lint / Types / Tests 잡이 부른다).
# 판정 스텝은 게시된 요약에서 막는 표기(`[critical]`·`[high]`)를 grep으로 찾는다. 프롬프트의 표기만 바꾸면 grep이 아무것도 찾지
# 못해 리뷰가 늘 통과로 판정된다 — 그 어긋남을 테스트로 막는다. 필요한 것: bash, grep, sed, sort.
set -euo pipefail

workflow="${1:-$(cd "$(dirname "$0")/../workflows" && pwd)/claude-code-review.yml}"
failed=0
fail() {
  echo "실패: $*" >&2
  failed=1
}

# 판정 스텝: `elif grep -qiE '<정규식>' <<< "$posted"; then` 한 줄
verdict_lines="$(grep -E "grep -qiE '.*' <<< \"\\\$posted\"" "$workflow" || true)"
if [[ "$(grep -c . <<<"$verdict_lines")" != 1 ]]; then
  echo "실패: 판정 스텝에서 게시된 요약을 grep하는 줄을 하나로 찾지 못했다 — 판정 스텝을 바꿨으면 이 테스트도 고친다" >&2
  exit 1
fi
regex="$(sed -E "s/.*grep -qiE '([^']*)'.*/\1/" <<<"$verdict_lines")"
# 정규식이 막는 심각도: `\]` 바로 앞의 `(a|b)` 묶음
blocking="$(sed -nE 's/.*\(([a-z|]+)\)\\\].*/\1/p' <<<"$regex" | tr '|' '\n' | sort -u)"
[[ -n "$blocking" ]] || {
  echo "실패: 판정 정규식에서 막는 심각도 묶음((a|b)\\])을 찾지 못했다 — 판정 정규식의 꼴을 바꿨으면 이 테스트의 추출식도 고친다: $regex" >&2
  exit 1
}

# 프롬프트: "심각도는 a / b / c 중 하나"
severity_line="$(grep -E '심각도는 [a-z]+( / [a-z]+)+ 중 하나' "$workflow" || true)"
if [[ "$(grep -c . <<<"$severity_line")" != 1 ]]; then
  echo "실패: 프롬프트에서 \"심각도는 … 중 하나\" 줄을 하나로 찾지 못했다" >&2
  exit 1
fi
severities="$(sed -E 's/.*심각도는 ([a-z]+( \/ [a-z]+)+) 중 하나.*/\1/' <<<"$severity_line" | tr -d ' ' | tr '/' '\n' | sort -u)"

# 프롬프트가 "다음 스텝이 찾는다"고 적은 줄에서 백틱으로 적은 표기 가운데 심각도인 것 — 다른 줄에서 심각도를 백틱으로 말해도 섞이지 않게
told="$(grep -F '다음 스텝이' "$workflow" | grep -oE '`\[[a-z]+\]`' | tr -d '`[]' | sort -u | grep -Fxf <(printf '%s\n' "$severities") || true)"

# 프롬프트가 정한 지적 머리말 꼴: 줄 하나가 통째로 `**[심각도] …**`인 것
template_lines="$(grep -E '^[[:space:]]*\*\*\[심각도\] .*\*\*[[:space:]]*$' "$workflow" || true)"
if [[ "$(grep -c . <<<"$template_lines")" != 1 ]]; then
  echo "실패: 프롬프트에서 지적 머리말 꼴(**[심각도] …**) 줄을 하나로 찾지 못했다" >&2
  exit 1
fi
template="$(sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' <<<"$template_lines")"

while IFS= read -r word; do
  grep -Fxq "$word" <<<"$severities" || fail "판정이 막는 '$word'가 프롬프트의 심각도 목록에 없다: $(tr '\n' ' ' <<<"$severities")"
done <<<"$blocking"
[[ "$told" == "$blocking" ]] ||
  fail "프롬프트가 막는다고 적은 표기($(tr '\n' ' ' <<<"$told"))와 판정이 막는 표기($(tr '\n' ' ' <<<"$blocking"))가 다르다"

# 프롬프트의 머리말 꼴에 심각도를 넣어 만들어, 막는 것만 판정에 걸리는지 본다
while IFS= read -r word; do
  heading="${template/심각도/$word}"
  if grep -Fxq "$word" <<<"$blocking"; then
    grep -qiE "$regex" <<<"$heading" || fail "막아야 할 머리말을 판정이 못 찾는다: $heading"
  else
    if grep -qiE "$regex" <<<"$heading"; then fail "막지 않을 머리말을 판정이 막는다: $heading"; fi
  fi
done <<<"$severities"

if ((failed)); then exit 1; fi
echo "review-markers: 통과 (막는 표기: $(tr '\n' ' ' <<<"$blocking"))"
