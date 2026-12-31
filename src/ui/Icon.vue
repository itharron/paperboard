<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ name: string; size?: number; strokeWidth?: number }>(), {
  size: 20,
  strokeWidth: 1.6,
})

const strokeIcons: Record<string, string[]> = {
  hand: [
    'M8 12.5V6.2a1.4 1.4 0 012.8 0v5.2',
    'M10.8 11.4V4.9a1.4 1.4 0 012.8 0v6.5',
    'M13.6 11.6V6.4a1.4 1.4 0 012.8 0v7.9',
    'M16.4 12v-2.2a1.4 1.4 0 012.8 0v5.4a5.6 5.6 0 01-5.6 5.6h-.7a4.6 4.6 0 01-3.6-1.8L5.6 14a1.4 1.4 0 012-2l1.6 1.6',
  ],
  square: ['M4.5 4.5h15v15h-15z'],
  circle: ['M12 4a8 8 0 100 16 8 8 0 000-16z'],
  diamond: ['M12 3.2l8.8 8.8-8.8 8.8L3.2 12z'],
  arrow: ['M4 20L19.4 4.6', 'M19.4 4.6h-6.2', 'M19.4 4.6v6.2'],
  line: ['M4.5 19.5L19.5 4.5'],
  pen: ['M3.2 20.8l3.9-.9L20 7.1l-3.1-3.1L4.1 16.9z', 'M16.9 4l3.1 3.1'],
  type: ['M5 5.5h14', 'M12 5.5v13', 'M9 18.5h6'],
  eraser: ['M7.5 20.5h9.5', 'M4.6 15.9l7.5-7.5 5.2 5.2-5.7 5.7H7.9z', 'M12.1 8.4l2.2-2.2 5.2 5.2-2.2 2.2'],
  laser: ['M12 3v3.3', 'M12 17.7V21', 'M3 12h3.3', 'M17.7 12H21', 'M12 8.6a3.4 3.4 0 100 6.8 3.4 3.4 0 000-6.8z'],
  frame: ['M7 3.2v17.6', 'M17 3.2v17.6', 'M3.2 7h17.6', 'M3.2 17h17.6'],
  image: ['M3.5 4.5h17v15h-17z', 'M3.5 16.2l4.7-4.7 3.3 3.3 3.2-3.2 5.3 5.3', 'M9.1 9.3a1.2 1.2 0 11-2.4 0 1.2 1.2 0 012.4 0z'],
  undo: ['M9 14.6L4 9.6l5-5', 'M4 9.6h9.6a5.4 5.4 0 010 10.8H9.2'],
  redo: ['M15 14.6l5-5-5-5', 'M20 9.6h-9.6a5.4 5.4 0 000 10.8h4.4'],
  trash: ['M4 6.6h16', 'M9.6 6.6V3.4h4.8v3.2', 'M6.6 6.6l1 14h8.8l1-14'],
  copy: ['M8.6 8.6h11v11h-11z', 'M15.4 5.6v-2h-11v11h2'],
  lock: ['M5.6 10.6h12.8v9.8H5.6z', 'M8.6 10.6V7a3.4 3.4 0 016.8 0v3.6'],
  unlock: ['M5.6 10.6h12.8v9.8H5.6z', 'M8.6 10.6V7a3.4 3.4 0 016.4-1.6'],
  front: ['M12 20.5V4', 'M12 4l-4.2 4.2', 'M12 4l4.2 4.2'],
  back: ['M12 3.5V20', 'M12 20l-4.2-4.2', 'M12 20l4.2-4.2'],
  forward: ['M6 14.5l6-6 6 6'],
  backward: ['M6 9.5l6 6 6-6'],
  group: ['M3.6 3.6h7.2v7.2H3.6z', 'M13.2 13.2h7.2v7.2h-7.2z'],
  ungroup: ['M3.6 3.6h7.2v7.2H3.6z', 'M13.2 13.2h7.2v7.2h-7.2z', 'M3.4 20.6L20.6 3.4'],
  download: ['M12 3.6v11.2', 'M12 14.8l-4-4', 'M12 14.8l4-4', 'M4.6 19.6h14.8'],
  share: [
    'M8.4 12a2.4 2.4 0 11-4.8 0 2.4 2.4 0 014.8 0z',
    'M20.4 6.6a2.4 2.4 0 11-4.8 0 2.4 2.4 0 014.8 0z',
    'M20.4 17.4a2.4 2.4 0 11-4.8 0 2.4 2.4 0 014.8 0z',
    'M8.1 10.9l7.2-3.2',
    'M8.1 13.1l7.2 3.2',
  ],
  moon: ['M20.4 14.6A8.6 8.6 0 019.4 3.6a8.6 8.6 0 1011 11z'],
  sun: [
    'M12 7.6a4.4 4.4 0 100 8.8 4.4 4.4 0 000-8.8z',
    'M12 2.2v2',
    'M12 19.8v2',
    'M2.2 12h2',
    'M19.8 12h2',
    'M5 5l1.5 1.5',
    'M17.5 17.5L19 19',
    'M19 5l-1.5 1.5',
    'M6.5 17.5L5 19',
  ],
  grid: ['M3.6 3.6h16.8v16.8H3.6z', 'M9.2 3.6v16.8', 'M14.8 3.6v16.8', 'M3.6 9.2h16.8', 'M3.6 14.8h16.8'],
  search: ['M11 4.6a6.4 6.4 0 100 12.8 6.4 6.4 0 000-12.8z', 'M15.8 15.8l4.4 4.4'],
  plus: ['M12 5.2v13.6', 'M5.2 12h13.6'],
  minus: ['M5.2 12h13.6'],
  close: ['M6.2 6.2l11.6 11.6', 'M17.8 6.2L6.2 17.8'],
  check: ['M5 12.6l4.6 4.6L19 7.4'],
  chevronDown: ['M6 9.4l6 6 6-6'],
  more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
  magnet: ['M6 4v7.2a6 6 0 0012 0V4h-4.2v7.2a1.8 1.8 0 01-3.6 0V4z'],
  pin: [
    'M15.2 7.2a4.4 4.4 0 100 8.8 4.4 4.4 0 000-8.8z',
    'M11.7 14.7L4.6 21.8',
  ],
  layers: ['M12 3.4l8.6 4.8-8.6 4.8L3.4 8.2z', 'M3.4 12.8l8.6 4.8 8.6-4.8'],
  alignLeft: ['M4 5.5h16', 'M4 10h9', 'M4 14.2h16', 'M4 18.7h9'],
  alignCenterH: ['M12 4v16', 'M6.6 8.4h10.8', 'M8.6 15.6h6.8'],
  fit: ['M4 9.2V4h5.2', 'M20 9.2V4h-5.2', 'M4 14.8V20h5.2', 'M20 14.8V20h-5.2'],
  history: ['M12 7.6v5l3 1.8', 'M12 3.6a8.4 8.4 0 108.4 8.4'],
  help: ['M9.6 9.2a2.6 2.6 0 115.1.9c-.3 1.2-1.6 1.7-2.3 2.6-.3.4-.4.8-.4 1.5', 'M12 18.2h.01'],
  keyboard: ['M2.8 6.6h18.4v10.8H2.8z', 'M6 10h.01', 'M9 10h.01', 'M12 10h.01', 'M15 10h.01', 'M18 10h.01', 'M7 14h10'],
  fillSolid: ['M4 4h16v16H4z'],
  fillHachure: ['M4 4h16v16H4z', 'M4 15l11-11', 'M4 20.4L20.4 4', 'M9.6 20.4L20.4 9.6'],
  fillCross: ['M4 4h16v16H4z', 'M4 15l11-11', 'M4 20.4L20.4 4', 'M9.6 20.4L20.4 9.6', 'M4 9.6L9.6 4', 'M14.4 20.4L20.4 14.4'],
  strokeSolid: ['M3 12h18'],
  strokeDashed: ['M3 12h4.6', 'M10.8 12h4.6', 'M18.6 12H21'],
  strokeDotted: ['M4 12h.01', 'M9 12h.01', 'M14 12h.01', 'M19 12h.01'],
  cornerRound: ['M4 20V10a6 6 0 016-6h10'],
  cornerSharp: ['M4 20V4h16'],
  textLeft: ['M4 6h16', 'M4 10.4h10', 'M4 14.8h16', 'M4 19.2h10'],
  textCenter: ['M4 6h16', 'M7 10.4h10', 'M4 14.8h16', 'M7 19.2h10'],
  textRight: ['M4 6h16', 'M10 10.4h10', 'M4 14.8h16', 'M10 19.2h10'],
  newFile: ['M6 3.4h7.6L19 8.8v11.8H6z', 'M13.4 3.6v5.4H19'],
  folder: ['M3.4 6.4h6l2 2.4h9.2v10.4H3.4z'],
  save: ['M4.4 4.4h12.2l3 3v12.2H4.4z', 'M8 4.4v5.4h6.4V4.4', 'M8 19.6v-6.2h8v6.2'],
  camera: ['M3.6 7.6h4l1.6-2.2h5.6l1.6 2.2h4v11.2H3.6z', 'M12 10.2a3.6 3.6 0 100 7.2 3.6 3.6 0 000-7.2z'],
  code: ['M9 7.6L4 12l5 4.4', 'M15 7.6L20 12l-5 4.4'],
  settings: [
    'M12 8.9a3.1 3.1 0 100 6.2 3.1 3.1 0 000-6.2z',
    'M12 3v2.1',
    'M12 18.9V21',
    'M3 12h2.1',
    'M18.9 12H21',
    'M5.6 5.6l1.5 1.5',
    'M16.9 16.9l1.5 1.5',
    'M18.4 5.6l-1.5 1.5',
    'M7.1 16.9l-1.5 1.5',
  ],
  sticky: ['M4.4 4.4h15.2v11.6l-4 4H4.4z', 'M19.6 16h-4v4'],
  penProfile: ['M3.6 20.4c3.2 0 5-9.6 8-9.6s4.8 5.2 8.8 1.6', 'M3.6 20.4h16.8'],
}

const fillIcons = new Set(['cursor', 'fillSolid'])

const paths = computed(() => strokeIcons[props.name] ?? [])
const isFilled = computed(() => fillIcons.has(props.name))
</script>

<template>
  <svg
    v-if="name === 'cursor'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    :fill="'currentColor'"
    stroke="none"
  >
    <path d="M5.2 3.2l14 7.9-6.3 1.5-2.4 6.2z" />
  </svg>
  <svg
    v-else
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    :stroke="isFilled ? 'none' : 'currentColor'"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path
      v-for="(d, i) in paths"
      :key="i"
      :d="d"
      :fill="isFilled ? (i === 0 ? 'currentColor' : 'none') : 'none'"
    />
  </svg>
</template>
