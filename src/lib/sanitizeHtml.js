// src/lib/sanitizeHtml.js — the one place stored/AI-generated HTML is cleaned
// before it reaches dangerouslySetInnerHTML (security finding F-0113).
//
// Blog posts come from the database (admin editor, AI generation, and the
// hazeseo publish webhook), so a poisoned post must not run script in a
// visitor's browser. DOMPurify parses with the browser's own HTML parser, so
// what it approves is what the browser renders.
//
// Allowlist = the formatting the blog actually uses (surveyed 2026-12-06: p, h1-h3,
// a, hr, strong, img, li/ul, code, em with href/src/alt) plus the obvious
// neighbours a rich-text editor emits. No style, no event handlers, no forms,
// no iframes/objects, no data-* attributes.
import DOMPurify from 'dompurify'

export const BLOG_ALLOWED_TAGS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
  'blockquote', 'ul', 'ol', 'li',
  'a', 'img', 'figure', 'figcaption',
  'code', 'pre', 'kbd',
  'span', 'div',
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
]

export const BLOG_ALLOWED_ATTR = [
  'href', 'title', 'target', 'rel',
  'src', 'alt', 'width', 'height', 'loading',
  'class', 'colspan', 'rowspan', 'scope', 'start', 'reversed',
]

const escapeHtml = (s) => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * Build a sanitizer on a DOMPurify instance (pass one bound to a window).
 * The hook is added to that instance only, so other DOMPurify users in the
 * bundle (posthog-js depends on it) are unaffected.
 * If DOMPurify can't run (no DOM), it fails closed: the HTML is shown as text.
 */
export function createBlogSanitizer(purify) {
  if (!purify || !purify.isSupported || typeof purify.sanitize !== 'function') {
    return (html) => escapeHtml(String(html ?? ''))
  }
  purify.addHook('afterSanitizeAttributes', (node) => {
    // `class` only as a code-highlighting hint. Anywhere else a post could borrow
    // the site's own utility classes (e.g. "fixed inset-0 z-50") to cover the
    // page with a link (Codex review).
    if (node.hasAttribute?.('class')) {
      const keep = (node.nodeName === 'CODE' || node.nodeName === 'PRE')
        && /^language-[\w-]{1,40}$/.test(node.getAttribute('class'))
      if (!keep) node.removeAttribute('class')
    }
    if (node.nodeName !== 'A' || !node.hasAttribute('target')) return
    if (node.getAttribute('target') !== '_blank') {
      // Only "new tab" is a legitimate target in a blog body.
      node.removeAttribute('target')
      return
    }
    // A new-tab link must not hand the opened page window.opener or our URL.
    const rel = new Set((node.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean))
    rel.delete('opener')
    rel.add('noopener')
    rel.add('noreferrer')
    node.setAttribute('rel', [...rel].join(' '))
  })
  const config = {
    ALLOWED_TAGS: BLOG_ALLOWED_TAGS,
    ALLOWED_ATTR: BLOG_ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  }
  return (html) => String(purify.sanitize(String(html ?? ''), config))
}

let browserSanitizer
/** Sanitize blog/AI HTML in the browser before dangerouslySetInnerHTML. */
export function sanitizeBlogHtml(html) {
  if (!browserSanitizer) {
    browserSanitizer = createBlogSanitizer(typeof window !== 'undefined' ? DOMPurify(window) : null)
  }
  return browserSanitizer(html)
}
