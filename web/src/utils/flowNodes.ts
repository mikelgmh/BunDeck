/**
 * Adaptador entre nodos del motor de flujos (daemon, capa A) y las filas
 * editables del Studio.
 *
 * - Nodo `action` ⇒ fila editable con ActionCard ({type, parameters}).
 * - Cualquier otro nodo (if/repeat/parallel/try/wait con until/switch/
 *   sequence/script/set-var/…) ⇒ fila de solo lectura en v1: se conserva
 *   verbatim (roundtrip sin pérdida: guardar sin tocar el paso Haz
 *   devuelve los nodos tal cual, incluidos los de control).
 * - Una fila de acción apagada (toggle en ActionCard) se OMITE al guardar
 *   (el motor no tiene `enabled` por nodo; el daemon filtra las filas
 *   apagadas al migrar acciones de botones, misma semántica).
 */

export type FlowActionRow = {
  rowKind: 'action'
  action: { type: string; pluginId?: string | null; parameters: Record<string, any>; enabled?: boolean }
  key: string
}

export type FlowReadonlyRow = {
  rowKind: 'readonly'
  node: any
  /** Resumen corto para la tarjeta (kind + detalle principal). */
  label: string
  key: string
}

export type FlowRow = FlowActionRow | FlowReadonlyRow

let rowSeq = 0
const nextKey = () => `row-${++rowSeq}-${Math.random().toString(36).slice(2, 7)}`

/** Resumen de un nodo no-acción para su tarjeta de solo lectura. */
export function describeFlowNode(node: any): string {
  const kind = String(node?.kind ?? '?')
  switch (kind) {
    case 'script':
      return `script:${node?.scriptId ?? '?'}`
    case 'set-var':
      return `set-var ${node?.name ?? ''} = ${node?.expr ?? ''}`.trim()
    case 'toggle-var':
      return `toggle-var ${node?.name ?? ''}`.trim()
    case 'wait':
      return node?.until ? `wait-until ${node.until}` : `wait ${node?.ms ?? 0}ms`
    case 'if':
      return `if ${node?.cond ?? ''}`
    case 'repeat':
      return node?.count !== undefined ? `repeat ×${node.count}` : `repeat while ${node?.while ?? ''}`
    case 'parallel':
      return `parallel ×${Array.isArray(node?.branches) ? node.branches.length : 0}`
    case 'sequence':
      return `sequence (${Array.isArray(node?.nodes) ? node.nodes.length : 0})`
    case 'switch':
      return `switch ${node?.expr ?? ''}`
    case 'try':
      return 'try/catch'
    case 'log':
      return `log ${String(node?.message ?? '').slice(0, 40)}`
    default:
      return kind
  }
}

export function nodeToRow(node: any): FlowRow {
  if (node && node.kind === 'action' && typeof node.type === 'string') {
    return {
      rowKind: 'action',
      key: nextKey(),
      action: {
        type: node.type,
        pluginId: node.pluginId ?? null,
        parameters: node.parameters && typeof node.parameters === 'object' ? { ...node.parameters } : {},
        ...(node.enabled === false ? { enabled: false } : {}),
      },
    }
  }
  return { rowKind: 'readonly', key: nextKey(), node, label: describeFlowNode(node) }
}

export function nodesToRows(nodes: any[] | undefined | null): FlowRow[] {
  if (!Array.isArray(nodes)) return []
  return nodes.filter((n) => n && typeof n === 'object').map(nodeToRow)
}

/** Filas ⇒ nodos guardables. Las acciones apagadas se omiten (ver cabecera). */
export function rowsToNodes(rows: FlowRow[]): any[] {
  const out: any[] = []
  for (const r of rows) {
    if (r.rowKind === 'readonly') {
      out.push(r.node)
    } else if (r.action.enabled !== false) {
      out.push({ kind: 'action', type: r.action.type, parameters: { ...(r.action.parameters ?? {}) } })
    }
  }
  return out
}

export function newActionRow(type: string): FlowActionRow {
  const pluginId = type.includes('.') ? type.slice(0, type.indexOf('.')) : null
  return {
    rowKind: 'action',
    key: nextKey(),
    action: { type, pluginId, parameters: {} },
  }
}

/** scriptIds referenciados por una lista de nodos (recursivo). */
export function scriptRefsInNodes(nodes: any): string[] {
  const out = new Set<string>()
  const visitList = (list: any): void => {
    if (!Array.isArray(list)) return
    for (const n of list) {
      if (!n || typeof n !== 'object') continue
      if (n.kind === 'script' && typeof n.scriptId === 'string' && n.scriptId) out.add(n.scriptId)
      visitList(n.then); visitList(n.else); visitList(n.try); visitList(n.catch)
      visitList(n.nodes); visitList(n.default)
      if (Array.isArray(n.branches)) {
        for (const b of n.branches) {
          if (Array.isArray(b)) visitList(b)
          else if (b && typeof b === 'object') { visitList(b.then); visitList(b.nodes) }
        }
      }
      if (Array.isArray(n.cases)) for (const c of n.cases) visitList(c?.nodes)
    }
  }
  visitList(nodes)
  return [...out]
}

/** ¿El nodo es editable como acción simple en v1? */
export function isEditableActionNode(node: any): boolean {
  return !!node && node.kind === 'action' && typeof node.type === 'string'
}
