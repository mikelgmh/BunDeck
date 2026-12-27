import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// REGRESSION BUG1: the remote approval modal occupied the whole screen.
// Cause: with `position:fixed; top:0; bottom:0` (fixed ones, set by the UA of
// `dialog:modal`) + `height:auto`, the abspos box stretches to the available
// height. The fix is `height: fit-content` (like its siblings
// `bd-qr`/`bd-ios`), so the modal is compact.
// jsdom does no layout, so the tripwire is the declared CSS; the real
// pixel measurement lives in the Playwright spec `qr-approval-dialog.spec.ts`.
const cssPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'bundeck.css')

function ruleFor(selector: string): string {
  const css = readFileSync(cssPath, 'utf8')
  const re = new RegExp(`${selector}\\s*\\{([^}]*)\\}`, 's')
  const match = css.match(re)
  if (!match) throw new Error(`regla no encontrada: ${selector}`)
  return match[1]
}

describe('QrDialog aprobación: altura compacta (BUG1)', () => {
  it('bd-remote-approval usa height: fit-content (no auto)', () => {
    const body = ruleFor(String.raw`\.bundeck dialog\.bd-dlg\.bd-remote-approval`)
    expect(body).toMatch(/height\s*:\s*fit-content/)
    expect(body).not.toMatch(/height\s*:\s*auto/)
  })

  it('sus hermanas siguen compactas (bd-qr, bd-ios)', () => {
    for (const variant of ['bd-qr', 'bd-ios']) {
      const body = ruleFor(String.raw`\.bundeck dialog\.bd-dlg\.${variant}`)
      expect(body).toMatch(/height\s*:\s*fit-content/)
    }
  })
})
