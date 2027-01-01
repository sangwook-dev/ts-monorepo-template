import type { Config } from 'prettier';

/** 저장소마다 복사해 두던 코드 모양. 쓰는 쪽은 package.json에 `"prettier": "lint-guardrails/prettier"`만 적는다 */
export default {
  arrowParens: 'avoid',
  bracketSameLine: false,
  singleQuote: true,
  trailingComma: 'all',
  semi: true,
  tabWidth: 2,
  printWidth: 80,
} satisfies Config;
