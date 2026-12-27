import { createPinia } from 'pinia'
import { markRaw } from 'vue'

// Create the Pinia instance
const pinia = createPinia()

// Mutation log only on demand: localStorage `bundeck:debug = 1`.
// Before, every mutation was logged in DEV, spamming the console on each tick.
if (import.meta.env.DEV) {
  let debug = false
  try {
    debug = typeof localStorage !== 'undefined' && localStorage.getItem('bundeck:debug') === '1'
  } catch {
    debug = false
  }
  if (debug) {
    pinia.use(({ store }) => {
      store.$subscribe((mutation, state) => {
        console.log('📦 Store updated:', store.$id, mutation, state)
      })
    })
  }
}

export default pinia
