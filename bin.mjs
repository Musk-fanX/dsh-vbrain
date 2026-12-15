// 雷达分箱：从 0° 起、每 45° 一区，边界落在轴上。
// 0° 进第 0 区，45° 进第 1 区，负角折算到最后一区。
export const binIndex = (angle, dirs = 8) => {
  const step = (Math.PI * 2) / dirs
  const turned = ((Number(angle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
  return Math.floor(turned / step) % dirs
}
