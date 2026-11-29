/**
 * Files attached in the Claude panel (📎 or drop): text files are read here and sent as text
 * (HTML as its readable text, so a 400 KB page fits), images as base64. Caps match the server's
 * (packages/studio/src/http.ts).
 */
export type Attachment =
  | { kind: 'text'; name: string; text: string }
  | { kind: 'image'; name: string; mediaType: ImageType; data: string };

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export const MAX_TEXT = 256 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES = 20;

const TEXT_EXT = /\.(html?|md|markdown|txt|json|jsonc|ya?ml|toml|csv|tsv|xml|svg|ini|cfg|conf|env\.example|sh|bash|ps1|py|js|mjs|cjs|ts|tsx|jsx|java|kt|go|rs|rb|php|cs|c|h|cpp|hpp|sql|graphql|proto|tf|dockerfile|gitignore|log)$/i;
const IMAGE_EXT: Record<string, ImageType> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←', middot: '·', times: '×' };

/** The readable text of an HTML page: no styles or comments, one line per block, entities decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|head)\b[\s\S]*?<\/\1>/gi, (m, tag: string) => (tag.toLowerCase() === 'head' ? (/<title>([\s\S]*?)<\/title>/i.exec(m)?.[1] ?? '') + '\n' : ''))
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, '\n$1\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(td|th)\b[^>]*>/gi, ' | ')
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n${'#'.repeat(Number(n))} `)
    .replace(/<br\s*\/?>|<\/(p|div|section|article|header|footer|main|aside|nav|h[1-6]|li|tr|table|ul|ol|pre|blockquote|figure|figcaption|details|summary|dt|dd)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .split('\n')
    .map((l) => l.replace(/[ \t\r\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type ReadResult = { ok: true; attachment: Attachment; note?: string } | { ok: false; error: string };

const kb = (n: number) => `${Math.round(n / 1024)} KB`;

function isText(f: { name: string; type: string }): boolean {
  return TEXT_EXT.test(f.name) || f.type.startsWith('text/') || /json|xml|yaml|javascript|typescript/.test(f.type);
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Read one dropped or picked file into an attachment, or say why it cannot go. */
export async function readAttachment(f: Pick<File, 'name' | 'type' | 'size' | 'text' | 'arrayBuffer'>): Promise<ReadResult> {
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase() ?? '';
  const image = IMAGE_EXT[ext] ?? (Object.values(IMAGE_EXT).includes(f.type as ImageType) ? (f.type as ImageType) : undefined);
  if (image) {
    if (f.size > MAX_IMAGE_BYTES) return { ok: false, error: `${f.name} is ${kb(f.size)}; images can be up to ${kb(MAX_IMAGE_BYTES)}.` };
    return { ok: true, attachment: { kind: 'image', name: f.name, mediaType: image, data: base64(new Uint8Array(await f.arrayBuffer())) } };
  }
  if (!isText(f)) return { ok: false, error: `${f.name} is not a text file or an image (png, jpeg, gif, webp), so Claude cannot read it here.` };
  const raw = await f.text();
  const html = /\.html?$/i.test(f.name) || f.type === 'text/html';
  const text = html ? htmlToText(raw) : raw;
  if (text.length > MAX_TEXT) {
    return { ok: false, error: `${f.name} is ${kb(text.length)} of text${html ? ' (after removing the HTML)' : ''}; attachments can be up to ${kb(MAX_TEXT)}. Start the editor with FLOWBENCH_READ_DIRS set to its folder and give Claude the path instead.` };
  }
  return { ok: true, attachment: { kind: 'text', name: f.name, text }, ...(html ? { note: `${kb(raw.length)} of HTML sent as ${kb(text.length)} of text` } : {}) };
}

export const attachmentLabel = (a: Attachment): string => (a.kind === 'text' ? `${a.name} · ${kb(a.text.length)}` : `${a.name} · image`);
