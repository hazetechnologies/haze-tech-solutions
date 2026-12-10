// Node test: `node --test src/lib/sanitizeHtml.spec.mjs` (no flags, no npm script).
//
// Regression for F-0113: BlogPost.jsx rendered post.content (DB / AI / webhook
// HTML) through dangerouslySetInnerHTML unsanitized.
//
// Why Node and not Deno like the other *.test.js files: DOMPurify needs a real
// HTML parser, and jsdom (the engine DOMPurify's own suite uses) reads env vars,
// which a bare `deno test` refuses. The DOM-free alternatives are worse than no
// test: under linkedom DOMPurify reports unsupported, and under happy-dom it
// reports SUPPORTED but lets <script> and onerror through (checked 2026-12-06).
// The `.spec.mjs` name keeps it out of Deno's default test glob.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import DOMPurify from 'dompurify'
import { createBlogSanitizer } from './sanitizeHtml.js'

const clean = createBlogSanitizer(DOMPurify(new JSDOM('').window))

test('F-0113: script payloads are stripped', () => {
  const out = clean('<p>Hi</p><script>alert(document.cookie)</script><img src=x onerror="alert(1)"><svg onload=alert(1)></svg>')
  assert.ok(!/<script/i.test(out), out)
  assert.ok(!/onerror|onload/i.test(out), out)
  assert.ok(!/<svg/i.test(out), out)
  assert.ok(out.includes('<p>Hi</p>'), out)
})

test('F-0113: javascript: links, iframes, forms, styles and event attributes are removed', () => {
  const out = clean(
    '<a href="javascript:alert(1)">x</a><a href=" JaVaScRiPt:alert(1)">y</a>' +
    '<iframe src="https://evil.example"></iframe><form action="/x"><input name=p></form>' +
    '<p style="position:fixed" onclick="alert(1)" data-x="1">z</p><object data="x"></object>' +
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  )
  assert.ok(!/javascript:/i.test(out), out)
  assert.ok(!/<(iframe|form|input|object|math|style)/i.test(out), out)
  assert.ok(!/style=|onclick|onerror|data-x/i.test(out), out)
})

test('the formatting the blog uses survives', () => {
  const html =
    '<h1>T</h1><h2>A</h2><h3>B</h3><p><strong>bold</strong> <em>it</em> <code>x()</code></p>' +
    '<ul><li>one</li></ul><ol><li>two</li></ol><hr>' +
    '<p><a href="https://hazetechsolutions.com/x" title="t">link</a></p>' +
    '<img src="https://cdn.example.com/a.png" alt="A">' +
    '<pre><code class="language-js">let a = 1</code></pre><blockquote><p>q</p></blockquote>'
  assert.equal(clean(html), html)
})

test('target=_blank links get rel="noopener noreferrer" (merged with existing rel)', () => {
  const doc = new JSDOM(clean(
    '<a href="https://a.example" target="_blank">a</a>' +
    '<a href="https://b.example" target="_blank" rel="nofollow opener">b</a>' +
    '<a href="https://c.example" target="evilframe">c</a>',
  )).window.document
  const [a, b, c] = doc.querySelectorAll('a')
  assert.equal(a.getAttribute('rel'), 'noopener noreferrer')
  assert.deepEqual(new Set(b.getAttribute('rel').split(' ')), new Set(['nofollow', 'noopener', 'noreferrer']))
  assert.equal(c.hasAttribute('target'), false)
})

test('class survives only as a language-* hint on code/pre (no borrowed overlay utilities)', () => {
  const out = clean(
    '<a class="fixed inset-0 z-50" href="https://evil.example">x</a>' +
    '<p class="hidden">p</p><code class="language-js fixed">a</code><code class="language-ts">b</code>',
  )
  assert.equal(out, '<a href="https://evil.example">x</a><p>p</p><code>a</code><code class="language-ts">b</code>')
})

test('null/undefined content renders as empty, never throws', () => {
  assert.equal(clean(null), '')
  assert.equal(clean(undefined), '')
})

test('without a working DOMPurify it fails closed (escaped text, no markup)', () => {
  assert.equal(createBlogSanitizer(null)('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;')
  // Outside a browser the default export is unsupported: it must not pass HTML through.
  assert.equal(DOMPurify.isSupported, false)
  assert.ok(!createBlogSanitizer(DOMPurify)('<img src=x onerror=alert(1)>').includes('<img'))
})
