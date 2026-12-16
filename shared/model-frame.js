// Row-major rigid transform from CAD coordinates into the displayed assembly.
export function displayPoint(point, matrix) {
  if (!matrix) return [...point];
  return [0, 1, 2].map((row) => point.reduce((sum, n, col) => sum + matrix[row * 4 + col] * n, matrix[row * 4 + 3]));
}

export function displayDirection(direction, matrix) {
  if (!matrix) return [...direction];
  return [0, 1, 2].map((row) => direction.reduce((sum, n, col) => sum + matrix[row * 4 + col] * n, 0));
}
