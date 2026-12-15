// 极坐标平衡：把主群放在极点周围，避免离群点把极点拖偏
// 只用 (a,b) 两维决定角度，不改变半径

const median = (values) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const madOf = (values) => {
  const m = median(values)
  return median(values.map((v) => Math.abs(v - m)))
}

const stdOf = (values) => {
  if (!values.length) return 0
  const mean = values.reduce((s, v) => s + v, 0) / values.length
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length)
}

// Weiszfeld 几何中位数，最多 16 次；重合点时按合力判定是否停
const geometricMedian = (points) => {
  const n = points.length
  if (!n) return { x: 0, y: 0 }
  const step = n > 500 ? Math.max(1, Math.floor(n / 500)) : 1
  const sample = []
  for (let i = 0; i < n; i += step) sample.push(points[i])
  let x = median(sample.map((p) => p[0]))
  let y = median(sample.map((p) => p[1]))
  for (let iter = 0; iter < 16; iter += 1) {
    let numX = 0
    let numY = 0
    let den = 0
    let coincident = 0
    let resX = 0
    let resY = 0
    for (const [px, py] of points) {
      const dx = px - x
      const dy = py - y
      const d = Math.hypot(dx, dy)
      if (d < 1e-12) {
        coincident += 1
        continue
      }
      numX += px / d
      numY += py / d
      den += 1 / d
      resX += dx / d
      resY += dy / d
    }
    if (coincident && Math.hypot(resX, resY) <= coincident) break
    if (!den) break
    const nx = numX / den
    const ny = numY / den
    if (Math.hypot(nx - x, ny - y) < 1e-6) {
      x = nx
      y = ny
      break
    }
    x = nx
    y = ny
  }
  return { x, y }
}

/**
 * 用一组点算「平衡变换」：缩放（MAD 宽度）+ 极点（几何中位数）。
 * 返回 transform(a,b) → [a',b']，供同一批点和后续点复用。
 */
export const makeBalance = (pairs) => {
  const n = pairs.length
  if (!n) return (a, b) => [Number(a), Number(b)]
  const as = pairs.map((p) => Number(p[0] ?? 0))
  const bs = pairs.map((p) => Number(p[1] ?? 0))
  const width = (values) => {
    const mad = madOf(values)
    if (mad > 1e-12) return mad / 0.67448975
    const sd = stdOf(values)
    if (sd > 1e-12) return sd
    return 1
  }
  const wa = width(as)
  const wb = width(bs)
  const scaled = pairs.map((p, i) => [as[i] / wa, bs[i] / wb])
  const origin = geometricMedian(scaled)
  return (a, b) => [Number(a) / wa - origin.x, Number(b) / wb - origin.y]
}

export const balancePolar = (pairs) => {
  const transform = makeBalance(pairs)
  return pairs.map((p) => transform(p[0], p[1]))
}
