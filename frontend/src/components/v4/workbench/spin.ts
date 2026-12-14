export const OPENING_YAW = -0.6;

/** Turn state shared by the pointer handlers and the render loop (mutable, outside React). */
export class Spin {
  yaw = OPENING_YAW;
  v = 0;
  dragging = false;
  grab() {
    this.dragging = true;
    this.v = 0;
  }
  drag(dyaw: number, dt: number) {
    this.yaw += dyaw;
    this.v = (dyaw / Math.max(1, dt)) * 16;
  }
  release(reduce: boolean) {
    this.dragging = false;
    this.v = reduce ? 0 : Math.max(-0.12, Math.min(0.12, this.v));
  }
  step(by: number | null) {
    this.v = 0;
    this.yaw = by == null ? OPENING_YAW : this.yaw + by;
  }
  /** Advance momentum one frame; true while still turning. */
  tick(onRest: (angle: number) => void): boolean {
    if (this.dragging || this.v === 0) return false;
    if (Math.abs(this.v) <= 0.0004) {
      this.v = 0;
      onRest(this.degrees());
      return false;
    }
    this.yaw += this.v;
    this.v *= 0.93;
    return true;
  }
  degrees(): number {
    const turned = Math.round(((this.yaw - OPENING_YAW) * 180) / Math.PI);
    return ((turned % 360) + 360) % 360;
  }
}
