import {parse, parseFragment, serialize} from 'parse5';
const rasterData = value => /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,[a-z0-9+/=\s]+$/i.test(value);

export const HTML_PREVIEW_POLICY = "default-src 'none'; script-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const blockedTags = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'meta', 'link', 'form', 'portal', 'fencedframe', 'animate', 'animatemotion', 'animatetransform', 'set']);
const networkAttributes = new Set(['srcset', 'ping', 'action', 'formaction', 'srcdoc', 'background', 'poster', 'data', 'manifest']);

/** Keep layout/CSS, while turning an HTML document into a static, offline preview. */
export function previewHtml(source) {
  const document = parse(String(source || ''));
  const clean = node => {
    if (node.childNodes) node.childNodes = node.childNodes.filter(child => !blockedTags.has(String(child.tagName).toLowerCase()) && child.nodeName !== '#documentType');
    if (node.attrs) node.attrs = node.attrs.filter(attribute => {
      const name = attribute.name.toLowerCase(), value = attribute.value.trim();
      if (name.startsWith('on') || networkAttributes.has(name) || name === 'autoplay') return false;
      if (name === 'href') return value.startsWith('#');
      if (name === 'src') return node.tagName === 'img' && rasterData(value);
      return true;
    });
    for (const child of node.childNodes || []) clean(child);
    if (node.content) clean(node.content);
  };
  clean(document);
  const html = document.childNodes.find(node => node.tagName === 'html');
  const head = html.childNodes.find(node => node.tagName === 'head');
  const prefix = parseFragment(`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_POLICY}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{color-scheme:light}body{min-width:0}img,video,canvas{max-width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>`).childNodes;
  for (const node of prefix) node.parentNode = head;
  head.childNodes = [...prefix, ...head.childNodes];
  return `<!doctype html>${serialize(document)}`;
}

/** Physical frame bounds scale with the page, so long documents scroll normally. */
export function htmlPreviewLayout({width, height, designWidth = 'auto', zoom = 1} = {}) {
  const availableWidth = Number.isFinite(width) && width > 0 ? width : 800;
  const availableHeight = Number.isFinite(height) && height > 0 ? height : 600;
  const factor = Number.isFinite(zoom) ? Math.max(0.5, Math.min(1.5, zoom)) : 1;
  const fixedWidth = Number(designWidth);
  const fixed = Number.isFinite(fixedWidth) && fixedWidth >= 320 && fixedWidth <= 1920;
  const pageWidth = fixed ? fixedWidth : availableWidth / factor;
  const scale = fixed ? Math.min(1, availableWidth / pageWidth) * factor : factor;
  return {pageWidth, pageHeight: Math.max(200, availableHeight / scale), scale, width: pageWidth * scale, height: Math.max(200, availableHeight)};
}
