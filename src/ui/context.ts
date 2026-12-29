import type { ComponentType } from 'react'

/** The parts of Voiden's renderer plugin context this plugin uses. */
export interface PluginContext {
  registerSidebarTab(side: 'left' | 'right', tab: { id: string; title: string; icon?: string; component: ComponentType<any> }): void
  addTab?(panelId: string, tab: { id: string; title: string; icon?: string; component: ComponentType<any>; props?: Record<string, unknown> }): void
  project: {
    getActiveProject(): Promise<string | null | undefined>
    getVoidFiles(): Promise<Array<{ path?: string; name?: string } | string>>
  }
  ui?: { showToast?(message: string, type?: 'info' | 'success' | 'warning' | 'error'): void }
}

let ctx: PluginContext | null = null
export const setContext = (c: PluginContext) => { ctx = c }
export const getContext = () => {
  if (!ctx) throw new Error('Scheduler plugin not loaded')
  return ctx
}
