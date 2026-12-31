import type { InjectionKey, Ref } from 'vue'
import type { Board, BoardSnapshot } from '../engine/board'

export const BOARD_KEY: InjectionKey<Ref<Board | null>> = Symbol('paperboard:board')
export const SNAP_KEY: InjectionKey<Ref<BoardSnapshot | null>> = Symbol('paperboard:snapshot')
