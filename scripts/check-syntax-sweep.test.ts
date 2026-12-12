/**
 * check-syntax-sweep.test.ts — el barrido detecta errores de sintaxis
 * también en código muerto (regresión: ActionsLibrary.vue llegó a master
 * con una comilla sin cerrar sin que build ni tests lo vieran, porque
 * ningún fichero lo importa).
 */
import { describe, expect, it } from 'bun:test';
import { parsesChunk, extractVueScripts, extractAstroFrontmatter } from './check-syntax-sweep';

describe('parsesChunk', () => {
  it('acepta TS válido', () => {
    expect(parsesChunk(`import { x } from './y';\nexport const f = (a: number): number => a + 1;`)).toBe(true);
  });

  it('rechaza la comilla sin cerrar (regresión ActionsLibrary b05c56d)', () => {
    expect(parsesChunk(`import { mdiIcon } from '../composables/useMdiIcons`)).toBe(false);
  });

  it('acepta el import ya corregido', () => {
    expect(parsesChunk(`import { mdiIcon } from '../composables/useMdiIcons';`)).toBe(true);
  });
});

describe('extractVueScripts', () => {
  it('extrae setup + normal e ignora el template', () => {
    const sfc = `<template><div>{{ x }}</div></template>\n<script setup lang="ts">const x = 1;</script>\n<script>export default {};</script>`;
    const blocks = extractVueScripts(sfc);
    expect(blocks).toHaveLength(2);
    expect(blocks.every(parsesChunk)).toBe(true);
  });

  it('el bloque roto se detecta al parsear', () => {
    const sfc = `<template><div/></template>\n<script setup lang="ts">import { mdiIcon } from '../composables/useMdiIcons</script>`;
    const blocks = extractVueScripts(sfc);
    expect(blocks).toHaveLength(1);
    expect(parsesChunk(blocks[0])).toBe(false);
  });
});

describe('extractAstroFrontmatter', () => {
  it('extrae el frontmatter y acepta TS válido', () => {
    const doc = `---\nconst x: number = 1;\n---\n<html></html>`;
    const blocks = extractAstroFrontmatter(doc);
    expect(blocks).toHaveLength(1);
    expect(parsesChunk(blocks[0])).toBe(true);
  });
});
