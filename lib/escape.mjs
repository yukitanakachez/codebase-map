// The one escaping function for HTML and SVG text and attributes.
// Characters XML 1.0 does not allow (control characters other than tab and line breaks, lone surrogates,
// U+FFFE and U+FFFF) are dropped.
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(ILLEGAL, '').replace(/[&<>"']/g, (c) => MAP[c]);
}
