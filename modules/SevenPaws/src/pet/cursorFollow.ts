/** Window-relative coordinates can extend beyond every edge, including other monitors. */
export function cursorFollow(x: number, y: number, originX = .49, originY = .37, previous?: { x: number; y: number } | null) {
  const dx = (x - originX) * 2, dy = (y - originY) * 2;
  const distance = Math.hypot(dx, dy);
  const scale = distance > 0 ? Math.tanh(distance * 1.15) / distance : 0;
  return { x, y, gazeX: dx * scale, gazeY: dy * scale,
    mouseX: .5 + Math.tanh(dx * .75) * .30 + (previous ? Math.tanh((x - previous.x) * 8) * .20 : 0),
    mouseY: .5 + Math.tanh(dy * .75) * .30 + (previous ? Math.tanh((y - previous.y) * 8) * .20 : 0),
    lean: Math.tanh(dx * .6) * .17 };
}
