// 回归：雷达分箱的边界对齐
// 运行：node test/bin.test.mjs
import assert from 'node:assert/strict'
import { binIndex } from '../bin.mjs'

const cases = [
  ['atan2(0.2, 1) → 第 0 区', Math.atan2(0.2, 1), 0],
  ['atan2(-0.2, 1) → 第 7 区', Math.atan2(-0.2, 1), 7],
  ['0° → 第 0 区', 0, 0],
  ['45° → 第 1 区', Math.PI / 4, 1],
  ['90° → 第 2 区', Math.PI / 2, 2],
  ['180° → 第 4 区', Math.PI, 4],
  ['270° → 第 6 区', (3 * Math.PI) / 2, 6],
  ['359.9° → 第 7 区', (359.9 * Math.PI) / 180, 7],
  ['-10°（顺时针）→ 第 7 区', (-10 * Math.PI) / 180, 7],
]

let failed = 0
for (const [name, angle, want] of cases) {
  const got = binIndex(angle, 8)
  if (got === want) {
    console.log('PASS', name, '→', got)
  } else {
    failed += 1
    console.error('FAIL', name, '→', got, '期望', want)
  }
}

assert.equal(failed, 0, '分箱回归失败')
console.log('全部通过')
