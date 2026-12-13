// A deliberately small, safe Markdown subset. Input is escaped first, so creator text can never
// produce HTML elements or attributes beyond the ones generated here. Links must be https.
import {esc} from '../format.ts';

function inline(s: string): string {
  // `s` is already escaped. Code spans first so their content is not formatted further.
  const codes: string[] = [];
  let out = s.replace(/`([^`]+)`/g, (_, c: string) => { codes.push(`<code>${c}</code>`); return `\u0000${codes.length - 1}\u0000`; });
  out = out.replace(/\[([^\]]{1,200})\]\((https:\/\/[^\s)"]{1,500})\)/g, (_, text: string, href: string) => `<a href="${href}" target="_blank" rel="noreferrer noopener">${text}</a>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]!);
}

export function markdown(source: string): string {
  const lines = esc(source.slice(0, 4000)).split(/\r?\n/);
  const html: string[] = [];
  let list: 'ul' | 'ol' | null = null, para: string[] = [];
  const flushPara = () => { if (para.length) { html.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const closeList = () => { if (list) { html.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,4})\s+(.*)$/.exec(line), ul = /^\s*[-*]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) { flushPara(); closeList(); continue; }
    if (h) { flushPara(); closeList(); const lvl = Math.min(6, h[1]!.length + 2); html.push(`<h${lvl}>${inline(h[2]!)}</h${lvl}>`); continue; }
    if (ul || ol) {
      flushPara();
      const kind = ul ? 'ul' : 'ol';
      if (list !== kind) { closeList(); html.push(`<${kind}>`); list = kind; }
      html.push(`<li>${inline((ul ?? ol)![1]!)}</li>`);
      continue;
    }
    closeList(); para.push(line.trim());
  }
  flushPara(); closeList();
  return `<div class="md">${html.join('')}</div>`;
}
