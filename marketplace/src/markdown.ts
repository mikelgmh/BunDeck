/**
 * Markdown mínimo y seguro para descripciones/notas de terceros (T3):
 * escapa TODO el HTML primero y después aplica un subconjunto (headings,
 * listas, blockquotes, bold/italic, código inline y en bloque, enlaces solo
 * https). Sin HTML crudo posible: `<script>`, `javascript:` y atributos
 * tipo onerror quedan como texto escapado.
 */

export function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inline(text: string): string {
  // El texto llega crudo: primero escapar, luego marcar el subconjunto.
  let out = escapeHtml(text);
  const codeSpans: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_m, code) => {
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  // Enlaces: solo https (el resto queda como texto literal ya escapado).
  out = out.replace(
    /\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g,
    (_m, label, url) => `<a href="${url}" rel="noopener noreferrer" target="_blank">${label}</a>`,
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i) => codeSpans[Number(i)] ?? '');
  return out;
}

export function renderMarkdown(md: string): string {
  const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;
  const isBlank = (l: string) => l.trim() === '';

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    // Bloque de código ``` ... ```
    if (line.trim().startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { buf.push(lines[i]); i++; }
      i++; // cierre (o EOF)
      html.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
        items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''));
        i++;
      }
      html.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^\s*>/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html.push(`<blockquote><p>${inline(buf.join(' '))}</p></blockquote>`);
      continue;
    }

    // Párrafo: líneas consecutivas no especiales.
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length && !isBlank(lines[i])
      && !lines[i].trim().startsWith('```')
      && !/^(#{1,3})\s+/.test(lines[i])
      && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])
      && !/^\s*>/.test(lines[i])
    ) { buf.push(lines[i]); i++; }
    html.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  return html.join('\n');
}
