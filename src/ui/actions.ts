import type { Board, Tool } from '../engine/board'

export interface Action {
  id: string
  label: string
  group: string
  keys?: string
  run: () => void
}

export interface ActionContext {
  board: Board
  openDialog: (name: 'export' | 'share' | 'snapshots' | 'help' | 'library' | 'prefs') => void
  toggleTheme: () => void
  toast: (message: string) => void
}

/** 简单模糊匹配：返回得分，null 表示不匹配 */
export function fuzzyScore(query: string, text: string): number | null {
  if (!query) return 0
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  if (t.includes(q)) return 100 - t.indexOf(q)
  let ti = 0
  let score = 0
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found === -1) return null
    score += found === ti ? 3 : 1
    ti = found + 1
  }
  return score
}

export function buildActions(ctx: ActionContext): Action[] {
  const { board } = ctx
  const tool = (t: Tool, label: string, keys: string): Action => ({
    id: `tool-${t}`,
    label,
    group: '工具',
    keys,
    run: () => board.setTool(t),
  })

  const actions: Action[] = [
    tool('selection', '选择工具', 'V'),
    tool('hand', '抓手（平移画布）', 'H'),
    tool('rectangle', '矩形', 'R'),
    tool('diamond', '菱形', 'D'),
    tool('ellipse', '椭圆', 'O'),
    tool('arrow', '箭头', 'A'),
    tool('line', '直线', 'L'),
    tool('freedraw', '自由笔', 'P'),
    tool('text', '文本', 'T'),
    tool('image', '插入图片', 'I'),
    tool('eraser', '橡皮', 'E'),
    tool('frame', '画板（frame）', 'F'),
    tool('laser', '激光笔', 'K'),

    { id: 'undo', label: '撤销', group: '编辑', keys: 'Ctrl+Z', run: () => board.undo() },
    { id: 'redo', label: '重做', group: '编辑', keys: 'Ctrl+Shift+Z', run: () => board.redo() },
    { id: 'delete', label: '删除选中元素', group: '编辑', keys: 'Delete', run: () => board.deleteSelection() },
    { id: 'duplicate', label: '创建副本', group: '编辑', keys: 'Ctrl+D', run: () => board.duplicateSelection() },
    { id: 'copy', label: '复制', group: '编辑', keys: 'Ctrl+C', run: () => board.copy() },
    { id: 'paste', label: '粘贴', group: '编辑', keys: 'Ctrl+V', run: () => void board.paste() },
    { id: 'select-all', label: '全选', group: '编辑', keys: 'Ctrl+A', run: () => board.selectAll() },
    { id: 'group', label: '成组', group: '编辑', keys: 'Ctrl+G', run: () => board.groupSelection() },
    { id: 'ungroup', label: '解组', group: '编辑', keys: 'Ctrl+Shift+G', run: () => board.ungroupSelection() },
    { id: 'lock', label: '锁定/解锁选中', group: '编辑', keys: 'Ctrl+Shift+L', run: () => board.toggleLockSelection() },
    { id: 'front', label: '置于顶层', group: '层级', keys: 'Ctrl+Shift+]', run: () => board.bringToFront() },
    { id: 'forward', label: '上移一层', group: '层级', keys: ']', run: () => board.bringForward() },
    { id: 'backward', label: '下移一层', group: '层级', keys: '[', run: () => board.sendBackward() },
    { id: 'back', label: '置于底层', group: '层级', keys: 'Ctrl+Shift+[', run: () => board.sendToBack() },
    { id: 'frame-from-selection', label: '用选区创建画板', group: '层级', run: () => board.createFrameFromSelection() },

    { id: 'align-left', label: '左对齐', group: '对齐', run: () => board.alignSelection('left') },
    { id: 'align-center-x', label: '水平居中', group: '对齐', run: () => board.alignSelection('centerX') },
    { id: 'align-right', label: '右对齐', group: '对齐', run: () => board.alignSelection('right') },
    { id: 'align-top', label: '顶对齐', group: '对齐', run: () => board.alignSelection('top') },
    { id: 'align-center-y', label: '垂直居中', group: '对齐', run: () => board.alignSelection('centerY') },
    { id: 'align-bottom', label: '底对齐', group: '对齐', run: () => board.alignSelection('bottom') },

    { id: 'zoom-in', label: '放大', group: '视图', keys: 'Ctrl+=', run: () => board.zoomIn() },
    { id: 'zoom-out', label: '缩小', group: '视图', keys: 'Ctrl+-', run: () => board.zoomOut() },
    { id: 'zoom-reset', label: '重置缩放 100%', group: '视图', keys: 'Ctrl+0', run: () => board.resetZoom() },
    { id: 'zoom-fit', label: '适应画布', group: '视图', keys: 'Shift+1', run: () => board.zoomToFit() },
    { id: 'zoom-selection', label: '缩放到选区', group: '视图', keys: 'Shift+2', run: () => board.zoomToSelection() },
    { id: 'grid', label: '切换背景图案（无/点阵/细网格/粗网格/等距/横线）', group: '视图', keys: "Ctrl+'", run: () => board.cyclePattern() },
    { id: 'theme', label: '切换深色/浅色主题', group: '视图', run: () => ctx.toggleTheme() },
    { id: 'snap', label: '开启/关闭智能吸附', group: '视图', run: () => board.setSnapEnabled(!board.snapEnabled) },
    {
      id: 'eraser-mode',
      label: '橡皮模式：按元素 / 按笔迹',
      group: '视图',
      run: () => board.setEraserMode(board.eraserMode === 'element' ? 'stroke' : 'element'),
    },

    { id: 'export', label: '导出图片（PNG / SVG）', group: '文件', keys: 'Ctrl+Shift+E', run: () => ctx.openDialog('export') },
    { id: 'save', label: '保存为 .excalidraw 文件', group: '文件', keys: 'Ctrl+S', run: () => void board.saveFile() },
    { id: 'open', label: '打开 .excalidraw 文件', group: '文件', keys: 'Ctrl+O', run: () => void board.openFile() },
    { id: 'new', label: '新建空白画布', group: '文件', run: () => board.newDocument() },
    { id: 'share', label: '生成只读分享链接', group: '文件', run: () => ctx.openDialog('share') },
    { id: 'snapshots', label: '版本快照', group: '文件', run: () => ctx.openDialog('snapshots') },
    { id: 'library', label: '图形库', group: '文件', run: () => ctx.openDialog('library') },
    { id: 'prefs', label: '偏好设置（主题 / 图案 / 吸附 / 默认样式 / 导出）', group: '设置', keys: 'Ctrl+,', run: () => ctx.openDialog('prefs') },
    {
      id: 'sticky',
      label: '粘滞工具开关（画完不弹回选择）',
      group: '设置',
      run: () => board.setStickyTool(!board.stickyTool),
    },
    { id: 'help', label: '快捷键与帮助', group: '帮助', run: () => ctx.openDialog('help') },
    {
      id: 'test-perf',
      label: '生成 1000 个元素（性能自检）',
      group: '帮助',
      run: () => {
        board.generateTestElements(1000)
        ctx.toast('已生成 1000 个元素')
      },
    },
  ]

  return actions
}

export const SHORTCUT_GROUPS: { title: string; items: { label: string; keys: string }[] }[] = [
  {
    title: '工具',
    items: [
      { label: '选择', keys: 'V / 1' },
      { label: '抓手', keys: 'H' },
      { label: '矩形', keys: 'R' },
      { label: '菱形', keys: 'D' },
      { label: '椭圆', keys: 'O' },
      { label: '箭头', keys: 'A' },
      { label: '直线', keys: 'L' },
      { label: '自由笔', keys: 'P' },
      { label: '文本', keys: 'T' },
      { label: '图片', keys: 'I' },
      { label: '橡皮', keys: 'E' },
      { label: '画板 Frame', keys: 'F' },
      { label: '激光笔', keys: 'K' },
    ],
  },
  {
    title: '画布',
    items: [
      { label: '缩放', keys: 'Ctrl + 滚轮' },
      { label: '平移', keys: '空格 + 拖拽 / 中键拖拽' },
      { label: '横向滚动', keys: 'Shift + 滚轮' },
      { label: '重置缩放', keys: 'Ctrl + 0' },
      { label: '适应画布', keys: 'Shift + 1' },
      { label: '缩放到选区', keys: 'Shift + 2' },
      { label: '切换网格', keys: "Ctrl + '" },
    ],
  },
  {
    title: '编辑',
    items: [
      { label: '撤销', keys: 'Ctrl + Z' },
      { label: '重做', keys: 'Ctrl + Shift + Z' },
      { label: '复制 / 粘贴', keys: 'Ctrl + C / V' },
      { label: '创建副本', keys: 'Ctrl + D' },
      { label: '全选', keys: 'Ctrl + A' },
      { label: '删除', keys: 'Delete' },
      { label: '成组 / 解组', keys: 'Ctrl + G / Ctrl + Shift + G' },
      { label: '锁定/解锁', keys: 'Ctrl + Shift + L' },
      { label: '上层 / 下层', keys: '] / [' },
      { label: '微移 1px', keys: '方向键' },
      { label: '微移 10px', keys: 'Shift + 方向键' },
      { label: '等比缩放', keys: 'Shift + 拖拽控制点' },
      { label: '复制拖拽', keys: 'Alt + 拖拽' },
    ],
  },
  {
    title: '文件',
    items: [
      { label: '保存文件', keys: 'Ctrl + S' },
      { label: '打开文件', keys: 'Ctrl + O' },
      { label: '导出图片', keys: 'Ctrl + Shift + E' },
      { label: '命令面板', keys: 'Ctrl + K / Ctrl + /' },
      { label: '编辑选中文本', keys: 'Enter' },
      { label: '取消 / 结束', keys: 'Esc' },
    ],
  },
]
