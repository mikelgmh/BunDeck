// Single i18n source: the singleton lives in useI18n.ts.
// This module only re-exports it so as not to keep two instances.
import { getI18n } from '../composables/useI18n'

const i18n = getI18n()

export default i18n
