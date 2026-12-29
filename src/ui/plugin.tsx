import { SchedulerTab } from './SchedulerTab.tsx'
import { setContext, type PluginContext } from './context.ts'

export default function voidenSchedulerUi(context: PluginContext) {
  return {
    onload() {
      setContext(context)
      context.registerSidebarTab('left', { id: 'voiden-scheduler', title: 'Scheduler', icon: 'Clock', component: SchedulerTab })
    },
    onunload() {},
  }
}
