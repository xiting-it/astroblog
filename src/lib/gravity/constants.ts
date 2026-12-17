/**
 * 场景共享常量。
 *
 * 视界半径、相机关键帧、图集尺寸这些数值全部与原站对齐，
 * 改这里就能整体调参，不用去着色器里翻魔数。
 */

/** 事件视界半径（世界单位）。吸积盘内缘、遮挡球都以此为准 */
export const HOLE_RADIUS = 1.94;

/** 光线追踪最远距离 */
export const TRACE_FAR = 36.2;

/**
 * 全局时间缩放。
 * 小于 1 会让吸积盘旋转、卡片飞入、噪声流动一起变慢——
 * 原站的速度在 27 寸屏上偏快，这里整体降速。
 */
export const TIME_SCALE = 0.55;

/** 相机关键帧的时间轴（非均匀分布） */
export const KEY_T = [0, 0.15, 0.4, 0.65, 0.9, 1];

/** 水平绕行角度：起手在黑洞背后，中段绕到侧上方 */
export const KEY_THETA = [-0.55, -0.48, 0.95, 2.05, 2.92, 3.18];

/** 俯仰角度：中段几乎平视赤道面，末段抬高俯视 */
export const KEY_ELEVATION = [0.18, 0.25, 0.92, 0.055, 0.24, 0.34];

/** 相机距离：中段最近，末段略微拉远。幅度拉开，黑洞本体大小变化更明显 */
export const KEY_RADIUS = [23.5, 22.0, 33.0, 15.5, 9.2, 10.8];

/** 图集网格：8×12 = 96 个方形单元格 */
export const ATLAS_COLS = 8;
export const ATLAS_ROWS = 12;
export const FORMULA_COUNT = ATLAS_COLS * ATLAS_ROWS;

/** 飞向视界的公式卡片数量（桌面 / 低性能） */
export const CARD_COUNT_HIGH = 120;
export const CARD_COUNT_LOW = 72;

/** 卡片飞入一周期的秒数。调长会更从容 */
export const CARD_DURATION = 46;

/** 光线追踪步数 */
export const TRACE_STEPS_HIGH = 144;
export const TRACE_STEPS_LOW = 112;

/** 弯曲公式曲面的张数。原站就是 9 张（7 张可见 + 2 张封面） */
export const SHEET_COUNT = 9;

/** 从第几张开始是「封面层」（贴着相机包住画面，默认隐藏） */
export const COVER_SHEET_START = 7;

/**
 * 落地页背景恒星数量。
 * 门户需要足够密的星空撑起宇宙感（用户要求按上一版再 ×3）；
 * 内页用 BACKDROP_STAR_COUNT，所以不受这里影响。
 */
export const STAR_COUNT_HIGH = 27000;
export const STAR_COUNT_LOW = 12000;

/**
 * 内页背景星空数量。
 * 用户明确：内页这个稀疏度刚好，不影响阅读，不要再加。
 */
export const BACKDROP_STAR_COUNT_HIGH = 9000;
export const BACKDROP_STAR_COUNT_LOW = 4000;

/** 恒星闪烁周期范围（秒），每颗星在此区间取随机值 */
export const TWINKLE_MIN = 3;
export const TWINKLE_MAX = 5;

/**
 * 幕布旋转角速度（度/秒）。
 * 以相机为轴心，屏幕上表现为整个星空绕底边中点缓慢转动，
 * 类似星轨延时摄影。1.4°/s 约 4 分 20 秒转完一圈。
 */
export const CURTAIN_SPEED_DEG = 1.4;
