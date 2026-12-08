/**
 * 智能体工具集成层（兼容入口）
 *
 * S1 起实现已拆分到 agent/tools/：
 *   tools.ts        ← 本文件，仅做转发，旧 import 路径不变
 *   tools/http.ts     超时 10s / 重试 3 次 / 缓存 5 分钟 / 统一错误码
 *   tools/weather.ts  天气（高德）
 *   tools/attraction.ts 景点（高德地点搜索）
 *   tools/transport.ts  交通比价（坐标 + 里程模型）
 *   tools/hotel.ts      住宿推荐（高德地点搜索）
 *   tools/food.ts       美食探索（高德地点搜索）
 *
 * 降级口径：任一工具拿不到真实数据 → 模板兜底并把 isEstimated 置 true，
 * 由 planner 汇总为行程 is_estimated=1，前端显示"约"。
 */
export * from './tools/index.js';
