/** Hover and sensor jitter are not strokes. A deliberate rub is bounded to 5 Hz. */
export class PetStroke {
  private point?: { x: number; y: number; time: number; zone: string };
  private travel = 0;
  private last = -Infinity;
  reset() { this.point = undefined; this.travel = 0; }
  move(x: number, y: number, zone: string | null, time: number, buttons = 0) {
    if ((zone !== 'head' && zone !== 'chin') || buttons || ![x,y,time].every(Number.isFinite)) { this.reset(); return false; }
    const previous = this.point;
    this.point = { x, y, time, zone };
    if (!previous || previous.zone !== zone || time - previous.time > 400 || time < previous.time) { this.travel = 0; return false; }
    const distance = Math.hypot(x - previous.x, y - previous.y);
    if (distance > 100) { this.travel = 0; return false; }
    if (distance >= 2) this.travel += distance;
    if (this.travel < 20 || time - this.last < 200) return false;
    this.travel = 0; this.last = time; return true;
  }
}
