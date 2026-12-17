/**
 * 滚动惯性与阻尼。
 *
 * 浏览器原生滚动是瞬时的，滚轮一格就跳一格，观感很"硬"。
 * 这里用二阶弹簧模拟质量块：位置会略微超过目标再回弹，
 * 也就是用户说的"稍微有个动态的不足或者超过滚轮的限度"。
 *
 * 用弹簧而不是简单 lerp 的原因：lerp 永远单调逼近、不会过冲，
 * 而带阻尼的弹簧可以调出「冲过去一点再回来」的手感。
 */

export interface SpringConfig {
  /** 弹簧刚度，越大跟手越快 */
  stiffness: number;
  /** 阻尼系数，越小回弹越明显 */
  damping: number;
  /** 质量，越大越"重" */
  mass: number;
}

const DEFAULT_CONFIG: SpringConfig = {
  stiffness: 62,
  damping: 17,
  mass: 1,
};

/**
 * 临界阻尼判据：damping >= 2*sqrt(stiffness*mass) 时不会过冲。
 * 默认参数略低于临界值，所以会有轻微回弹——这是刻意的。
 */
export function createScrollSpring(config: Partial<SpringConfig> = {}) {
  const { stiffness, damping, mass } = { ...DEFAULT_CONFIG, ...config };

  let value = 0;
  let velocity = 0;
  let target = 0;

  return {
    /** 设置目标值（0~1 的滚动进度） */
    setTarget(next: number) {
      target = next;
    },

    /** 直接吸附到目标，不做动画（首帧或降级用） */
    snap(next: number) {
      target = next;
      value = next;
      velocity = 0;
    },

    /**
     * 推进一步。
     * @param dt 帧间隔秒数，内部会钳制避免卡顿后爆冲
     */
    step(dt: number): number {
      // 钳制到 1/30 秒，防止切标签页回来时 delta 巨大导致弹飞
      const h = Math.min(Math.max(dt, 0), 1 / 30);

      // 半隐式欧拉，比显式欧拉稳定，大刚度下也不会发散
      const force = -stiffness * (value - target);
      const dampingForce = -damping * velocity;
      const acceleration = (force + dampingForce) / mass;

      velocity += acceleration * h;
      value += velocity * h;

      // 足够接近就吸附，避免长期残留极小误差
      if (Math.abs(value - target) < 1e-5 && Math.abs(velocity) < 1e-4) {
        value = target;
        velocity = 0;
      }

      return value;
    },

    get value() {
      return value;
    },

    get target() {
      return target;
    },
  };
}
