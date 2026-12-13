/**
 * Filas apagadas (`enabled: false` desde el inspector): no se ejecutan en
 * la pulsación real, ni en listas directas ni en reglas ni en rotación alt.
 * "Probar" por fila sí las ejecuta (gesto explícito, vía /actions/execute).
 */
import { describe, it, expect } from 'bun:test';
import { buttonDataToNodes } from '../flow/migrate';

const a = (type: string, enabled?: boolean) => ({
  id: `x-${type}`,
  type,
  parameters: {},
  ...(enabled === undefined ? {} : { enabled }),
});

describe('enabled:false se omite al ejecutar', () => {
  it('filtra la lista directa (short)', () => {
    const data = { actions: [a('shell', false), a('web')], mode: 'seq', rules: [] };
    const { nodes } = buttonDataToNodes(data, 'short');
    expect(nodes.length).toBe(1);
    expect((nodes[0] as any).type).toBe('web');
  });

  it('filtra pressActions por tipo', () => {
    const data = {
      actions: [],
      pressActions: { double: [a('shell', false)] },
      mode: 'seq',
      rules: [],
    };
    const { nodes, hasContent } = buttonDataToNodes(data, 'double');
    expect(nodes.length).toBe(0);
    expect(hasContent).toBe(false);
  });

  it('filtra then/else de las reglas', () => {
    const data = {
      actions: [],
      mode: 'seq',
      rules: [{ on: true, when: 'press', cond: 'true', then: [a('shell', false)], else: [a('web')] }],
    };
    const { nodes } = buttonDataToNodes(data, 'short');
    expect(nodes.length).toBe(1);
    const n = nodes[0] as any;
    // if con then vacío + else con 1 acción
    expect(n.kind).toBe('if');
    expect(n.then.length).toBe(0);
    expect(n.else.length).toBe(1);
  });

  it('sin enabled (ausente) todo sigue ejecutándose', () => {
    const data = { actions: [a('shell')], mode: 'seq', rules: [] };
    expect(buttonDataToNodes(data, 'short').nodes.length).toBe(1);
  });
});
