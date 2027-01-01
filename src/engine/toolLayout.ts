/**
 * 工具栏布局：常驻 9 个常用工具（数字键 1–9 按位序绑定）+ 「更多工具」浮层（0 键开合）。
 * 键位、角标、命令面板、快捷键文档全部从这里取，避免出现「角标写的键和实际按键不一致」。
 */
import type { Tool } from './board'

export interface ToolDef {
  tool: Tool
  /** Icon.vue 里的图标名 */
  icon: string
  label: string
  /** 角标显示的键位（常驻位 = 1–9；浮层内 = 1–8） */
  key: string
  /** 兼容旧习惯的字母快捷键（与数字键等价） */
  letter: string
}

/**
 * 取舍结果（使用频率优先，毛笔 / 荧光笔必须在常驻位）：
 * 保留：选择、自由笔、毛笔、荧光笔、橡皮、矩形、椭圆、箭头、文本
 * 让位：抓手（空格 + 拖拽已能平移）、菱形、直线、画板、套索、油漆桶、激光笔、图片
 */
export const PINNED_TOOLS: ToolDef[] = [
  { tool: 'selection', icon: 'cursor', label: '选择', key: '1', letter: 'V' },
  { tool: 'freedraw', icon: 'pen', label: '自由笔', key: '2', letter: 'P' },
  { tool: 'brush', icon: 'brush', label: '毛笔', key: '3', letter: 'B' },
  { tool: 'marker', icon: 'marker', label: '荧光笔', key: '4', letter: 'M' },
  { tool: 'eraser', icon: 'eraser', label: '橡皮', key: '5', letter: 'E' },
  { tool: 'rectangle', icon: 'square', label: '矩形', key: '6', letter: 'R' },
  { tool: 'ellipse', icon: 'circle', label: '椭圆', key: '7', letter: 'O' },
  { tool: 'arrow', icon: 'arrow', label: '箭头', key: '8', letter: 'A' },
  { tool: 'text', icon: 'type', label: '文本', key: '9', letter: 'T' },
]

/** 低频工具：进「更多工具」浮层，主工具条不再横向/纵向膨胀 */
export const MORE_TOOLS: ToolDef[] = [
  { tool: 'hand', icon: 'hand', label: '抓手（平移）', key: '1', letter: 'H' },
  { tool: 'diamond', icon: 'diamond', label: '菱形', key: '2', letter: 'D' },
  { tool: 'line', icon: 'line', label: '直线', key: '3', letter: 'L' },
  { tool: 'frame', icon: 'frame', label: '画板（frame）', key: '4', letter: 'F' },
  { tool: 'lasso', icon: 'lasso', label: '套索选择', key: '5', letter: 'Q' },
  { tool: 'bucket', icon: 'bucket', label: '油漆桶', key: '6', letter: 'G' },
  { tool: 'laser', icon: 'laser', label: '激光笔', key: '7', letter: 'K' },
  { tool: 'image', icon: 'image', label: '插入图片', key: '8', letter: 'I' },
]

export const ALL_TOOL_DEFS: ToolDef[] = [...PINNED_TOOLS, ...MORE_TOOLS]

export function toolDefOf(tool: Tool): ToolDef | undefined {
  return ALL_TOOL_DEFS.find((d) => d.tool === tool)
}

/** 数字键 → 常驻位工具（1–9） */
export function pinnedToolAt(index: number): Tool | null {
  return PINNED_TOOLS[index - 1]?.tool ?? null
}
