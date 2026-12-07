// ═══════════════════════════════════════════════════════════════════════════
// Astro-safe SEO / AEO / GEO writer & internal link catalog (PR 2)
// Active ONLY when OUTPUT_STYLE=astro. Default OUTPUT_STYLE=wordpress leaves
// legacy WordPress generation byte-for-byte unchanged.
// ═══════════════════════════════════════════════════════════════════════════

import { parseFragment } from 'parse5';
import { decodeHTML, decodeHTMLAttribute, decodeHTMLStrict } from 'entities';

const DEFAULT_ASTRO_REPO = 'edorfanini00/celeritech-website-remake';
const DEFAULT_ASTRO_REF = 'main';
const DEFAULT_CATALOG_TTL_MS = 15 * 60 * 1000; // 15 minutes

// Retired routes from Astro src/lib/content.ts (S/4HANA & retired retail offers).
export const RETIRED_ASTRO_ROUTES = new Set([
    '/sap-s4-hana/',
    '/es/sap-s4-hana-2/',
    '/sap-s4-hana-cloud/',
    '/es/sap-s4-hana-cloud-2/',
    '/sap-s4-hana-migration/',
    '/es/migracion-a-sap-s-4hana/',
    '/celeris-4you/',
    '/es/celeris-4you-2/',
    '/retail/',
    '/es/minoritas/',
]);

const INELIGIBLE_ASTRO_ROUTE_RE = /^\/(?:blog-prueba|blog_|netsuite-erp-miami|mobile-sales-2)\//i;
const ELIGIBLE_PAGE_FAMILIES = new Set(['product', 'service', 'industry', 'company-resource']);
const S4HANA_RE = /\bs\/?4\s*-?\s*hana\b/i;

// ─── Output Style Flag Resolution ────────────────────────────────────────────
// Strictly defaults to 'wordpress' unless OUTPUT_STYLE=astro is explicitly set
// (or an explicit per-call override of 'astro' is supplied).
export function resolveOutputStyle(override, env = process.env) {
    const raw = String(override ?? env?.OUTPUT_STYLE ?? 'wordpress').trim().toLowerCase();
    return raw === 'astro' ? 'astro' : 'wordpress';
}

// ─── HTML Entity Normalization & Dash Stripping ──────────────────────────────
// WHATWG HTML5 §13.2.5.73 numeric character reference cp1252 remap (0x80-0x9F).
const WHATWG_CP1252_MAP = new Map([
    [0x80, 0x20ac], [0x82, 0x201a], [0x83, 0x0192], [0x84, 0x201e],
    [0x85, 0x2026], [0x86, 0x2020], [0x87, 0x2021], [0x88, 0x02c6],
    [0x89, 0x2030], [0x8a, 0x0160], [0x8b, 0x2039], [0x8c, 0x0152],
    [0x8e, 0x017d], [0x91, 0x2018], [0x92, 0x2019], [0x93, 0x201c],
    [0x94, 0x201d], [0x95, 0x2022], [0x96, 0x2013], [0x97, 0x2014],
    [0x98, 0x02dc], [0x99, 0x2122], [0x9a, 0x0161], [0x9b, 0x203a],
    [0x9c, 0x0153], [0x9e, 0x017e], [0x9f, 0x0178],
]);

const CASE_INSENSITIVE_NAMED_EXTRAS = {
    tab: '\t',
    newline: '\n',
};

function decodeWhatwgCodePoint(rawDigits, radix) {
    const trimmed = String(rawDigits || '').replace(/^0+/, '');
    if (!trimmed) return '\uFFFD';
    if ((radix === 16 && trimmed.length > 6) || (radix === 10 && trimmed.length > 7)) {
        return '\uFFFD';
    }
    const cp = parseInt(trimmed, radix);
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return '\uFFFD';
    }
    if (WHATWG_CP1252_MAP.has(cp)) {
        return String.fromCodePoint(WHATWG_CP1252_MAP.get(cp));
    }
    return String.fromCodePoint(cp);
}

function resolveNamedEntity(name) {
    const exact = `&${name};`;
    const decodedExact = decodeHTMLStrict(exact);
    if (decodedExact !== exact) return decodedExact;

    const lowerName = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(CASE_INSENSITIVE_NAMED_EXTRAS, lowerName)) {
        return CASE_INSENSITIVE_NAMED_EXTRAS[lowerName];
    }
    const lower = `&${lowerName};`;
    const decodedLower = decodeHTMLStrict(lower);
    if (decodedLower !== lower) return decodedLower;

    return null;
}

function decodeHtmlEntitiesOnce(str, { attributeMode = false } = {}) {
    let out = String(str || '')
        .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => decodeWhatwgCodePoint(hex, 16))
        .replace(/&#([0-9]+);?/g, (_m, dec) => decodeWhatwgCodePoint(dec, 10));

    out = attributeMode ? decodeHTMLAttribute(out) : decodeHTML(out);

    // Case-insensitive named entities with semicolon (e.g. &MDASH;, &NDASH;, &COLON;, &TAB;, &NEWLINE;)
    out = out.replace(/&([a-zA-Z][a-zA-Z0-9]{1,31});/g, (full, name) => {
        const resolved = resolveNamedEntity(name);
        return resolved !== null ? resolved : full;
    });

    // Named entities without semicolon when not followed by identifier chars or '=' (e.g. &ndash, &mdash, &horbar, &colon)
    out = out.replace(/&([a-zA-Z][a-zA-Z0-9]{1,31})(?![a-zA-Z0-9;=])/g, (full, name) => {
        const resolved = resolveNamedEntity(name);
        return resolved !== null ? resolved : full;
    });

    return out;
}

function decodeHtmlEntitiesToFixpoint(input, { attributeMode = false, maxPasses = 16 } = {}) {
    let cur = String(input ?? '');
    if (!cur.includes('&')) return { value: cur, converged: true };

    for (let i = 0; i < maxPasses; i++) {
        const next = decodeHtmlEntitiesOnce(cur, { attributeMode });
        if (next === cur) {
            return { value: cur, converged: true };
        }
        cur = next;
        if (!cur.includes('&')) {
            return { value: cur, converged: true };
        }
    }
    const checkNext = decodeHtmlEntitiesOnce(cur, { attributeMode });
    return { value: cur, converged: checkNext === cur };
}

/**
 * Full HTML5 entity normalization:
 * - Decimal and hexadecimal numeric character references (with or without ';', leading zeros)
 * - WHATWG HTML5 cp1252 (0x80-0x9F) remap (e.g. &#150;/&#x96; -> U+2013, &#151;/&#x97; -> U+2014)
 * - Full HTML5 named character references (with or without ';', including case-insensitive variants)
 * - Iterated to a bounded fixpoint so multi-encoded entities normalize cleanly.
 */
export function normalizeHtmlEntities(input, options = {}) {
    return decodeHtmlEntitiesToFixpoint(input, options).value;
}

// All editorial dash glyphs forbidden in Astro prose/metadata/alt text:
// U+2012 figure dash, U+2013 en dash, U+2014 em dash, U+2015 horizontal bar,
// U+2212 minus sign, U+2E3A two-em dash, U+2E3B three-em dash, U+FE58 small em dash, U+FF0D fullwidth hyphen-minus.
const UNICODE_DASH_CHARS = '\u2012\u2013\u2014\u2015\u2212\u2E3A\u2E3B\uFE58\uFF0D';
const UNICODE_DASH_RE_SRC = `[${UNICODE_DASH_CHARS}]`;

/**
 * Normalize em dashes (—), en dashes (–), horizontal bars (―), other Unicode dash glyphs,
 * HTML/numeric/cp1252 dash entities (with or without semicolons), double hyphens (--),
 * and spaced hyphens (" - ") out of customer-facing text, while preserving normal unspaced
 * hyphens inside compound words and numbers (e.g. "sap-business-one", "on-premises", "15-30").
 */
export function stripDashesFromText(input, { preserveEdgeSeparator = false } = {}) {
    if (!input) return '';
    let out = normalizeHtmlEntities(input);

    // 1. Numeric ranges with any Unicode dash glyph -> plain unspaced hyphen (e.g. "15–30" -> "15-30").
    out = out.replace(new RegExp(`(\\d)[ \\t]*${UNICODE_DASH_RE_SRC}[ \\t]*(\\d)`, 'g'), '$1-$2');

    // 2. Unspaced en/figure/minus/fullwidth dash between letters (e.g. "US–LatAm", "cost–benefit") -> plain hyphen.
    out = out.replace(/([\p{L}])[\u2012\u2013\u2212\uFF0D]([\p{L}])/gu, '$1-$2');

    // 2b. Unspaced minus/fullwidth sign directly before a number at start or after whitespace/opening delimiter (e.g. "−5%" -> "-5%").
    out = out.replace(/(^|[\s([{"'])[\u2212\uFF0D](\d)/g, '$1-$2');

    // 3. Spaced Unicode dashes, spaced hyphens (" - ", " -- "), or multi-hyphens ("--") -> comma pause.
    out = out.replace(new RegExp(`[ \\t]+(?:${UNICODE_DASH_RE_SRC}+|-+)[ \\t]+`, 'g'), ', ');

    // 4. Unspaced em/horizontal/multi-em dash or double-hyphen between word/number tokens -> comma pause.
    out = out.replace(
        new RegExp(`([\\p{L}\\p{N})\\]"'])(?:${UNICODE_DASH_RE_SRC}+|--+)([\\p{L}\\p{N}(\\["'])`, 'gu'),
        '$1, $2',
    );

    if (!preserveEdgeSeparator) {
        // Leading / trailing stray dashes or double-hyphens at string boundaries
        out = out.replace(new RegExp(`^[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+)[ \\t]*`, 'g'), '');
        out = out.replace(new RegExp(`[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+)[ \\t]*$`, 'g'), '');
    }

    // 5. Any remaining stray Unicode dash glyphs or double-hyphens anywhere
    out = out.replace(new RegExp(`[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+)[ \\t]*`, 'g'), ', ');

    // 6. Clean up duplicate punctuation produced adjacent to existing punctuation (e.g. ":, " or ",, ")
    out = out
        .replace(/([,:;.!?])\s*,\s*/g, '$1 ')
        .replace(/,\s*([,:;.!?])/g, '$1')
        .replace(/\(\s*,\s*/g, '(')
        .replace(/\s*,\s*\)/g, ')');

    if (!preserveEdgeSeparator) {
        out = out.replace(/^,\s+/, '').replace(/\s*,\s*$/, '');
    }

    // Collapse duplicate horizontal spaces without collapsing newlines
    out = out.replace(/[ \t]{2,}/g, ' ');
    return out;
}

const HTML_NS = 'http://www.w3.org/1999/xhtml';

const VOID_HTML_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img',
    'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const INLINE_TAGS = new Set([
    'strong', 'b', 'em', 'i', 'a', 'code', 'mark', 'u', 's',
    'small', 'sub', 'sup', 'abbr', 'cite', 'q', 'time', 'span',
    'kbd', 'samp', 'del', 'ins',
]);

const CODE_SKIP_TAGS = new Set([
    'code', 'pre', 'script', 'style', 'svg', 'math', 'template', 'noscript', 'textarea',
]);

const BLOCK_TRIM_COMMA_TAGS = new Set([
    'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'td', 'th', 'figcaption', 'dt', 'dd',
]);

const BOOLEAN_HTML_ATTRS = new Set([
    'reversed', 'disabled', 'checked', 'readonly', 'required', 'hidden', 'multiple', 'selected',
]);

export function escapeHtmlText(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function escapeHtmlAttr(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

const INTER_TAG_SOLE_DASH_RE = new RegExp(`^[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+)[ \\t]*$`);
const LEADING_INLINE_DASH_RE = new RegExp(`^[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+|[ \\t]+-+[ \\t]+)[ \\t]*`);
const LEADING_INLINE_DASH_STRIP_RE = new RegExp(`^[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+|-+)[ \\t]*`);
const TRAILING_INLINE_DASH_RE = new RegExp(`[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+|[ \\t]+-+[ \\t]+)[ \\t]*$`);
const TRAILING_INLINE_DASH_STRIP_RE = new RegExp(`[ \\t]*(?:${UNICODE_DASH_RE_SRC}+|--+|-+)[ \\t]*$`);

function emitDashStrippedNodes(children, insideCode = false) {
    if (!Array.isArray(children) || !children.length) return '';

    return children.map((child, idx) => {
        if (!child) return '';
        if (child.nodeName === '#comment') {
            return `<!--${String(child.data || '').replace(/-->/g, '--&gt;')}-->`;
        }
        if (child.nodeName === '#documentType') {
            return '';
        }
        if (child.nodeName === '#text') {
            if (insideCode) {
                return escapeHtmlText(child.value);
            }

            const prev = children[idx - 1];
            const next = children[idx + 1];
            const afterInline = Boolean(prev?.tagName && INLINE_TAGS.has(prev.tagName.toLowerCase()));
            const beforeInline = Boolean(next?.tagName && INLINE_TAGS.has(next.tagName.toLowerCase()));
            const decoded = normalizeHtmlEntities(child.value);

            // Inter-tag sole dash or double-hyphen (e.g. <strong>Label</strong>—<em>value</em> or <strong>A</strong>--<em>B</em>)
            if (INTER_TAG_SOLE_DASH_RE.test(decoded)) {
                return (afterInline || beforeInline) ? ', ' : '';
            }

            let textPart = decoded;
            let prefixComma = false;
            let suffixComma = false;

            if (afterInline && LEADING_INLINE_DASH_RE.test(textPart)) {
                textPart = textPart.replace(LEADING_INLINE_DASH_STRIP_RE, '');
                prefixComma = true;
            }
            if (beforeInline && TRAILING_INLINE_DASH_RE.test(textPart)) {
                textPart = textPart.replace(TRAILING_INLINE_DASH_STRIP_RE, '');
                suffixComma = true;
            }

            const hasLeadingSpace = /^[ \t]/.test(textPart);
            const hasTrailingSpace = /[ \t]$/.test(textPart);
            let cleaned = stripDashesFromText(textPart, {
                preserveEdgeSeparator: hasLeadingSpace || hasTrailingSpace,
            });

            if (prefixComma) {
                cleaned = cleaned ? `, ${cleaned.replace(/^[ \t,]+/, '')}` : ', ';
            }
            if (suffixComma) {
                cleaned = cleaned ? `${cleaned.replace(/[ \t,]+$/, '')}, ` : ', ';
            }
            return escapeHtmlText(cleaned);
        }

        const tag = String(child.tagName || child.nodeName || '').toLowerCase();
        if (!tag || tag.startsWith('#')) return '';

        const nextInsideCode = insideCode || CODE_SKIP_TAGS.has(tag);
        let attrStr = '';
        for (const attr of child.attrs || []) {
            const aName = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
            const lowerAttr = aName.toLowerCase();
            if (!nextInsideCode && (lowerAttr === 'alt' || lowerAttr === 'title' || lowerAttr === 'aria-label')) {
                const cleanedAttr = stripDashesFromText(attr.value).trim();
                attrStr += ` ${aName}="${escapeHtmlAttr(cleanedAttr)}"`;
            } else if (attr.value === '' && BOOLEAN_HTML_ATTRS.has(lowerAttr)) {
                attrStr += ` ${aName}`;
            } else {
                attrStr += ` ${aName}="${escapeHtmlAttr(attr.value)}"`;
            }
        }

        if (VOID_HTML_TAGS.has(tag)) {
            return `<${tag}${attrStr} />`;
        }
        if (tag === 'template' && child.content) {
            const inner = emitDashStrippedNodes(child.content.childNodes || [], true);
            return `<template${attrStr}>${inner}</template>`;
        }
        if (tag === 'script' || tag === 'style') {
            const rawInner = (child.childNodes || []).map(c => c.value || '').join('');
            return `<${tag}${attrStr}>${rawInner}</${tag}>`;
        }

        let inner = emitDashStrippedNodes(child.childNodes || [], nextInsideCode);
        if (!nextInsideCode && BLOCK_TRIM_COMMA_TAGS.has(tag)) {
            inner = inner.replace(/^\s*,\s+/, '').replace(/\s*,\s*$/, '');
        }
        return `<${tag}${attrStr}>${inner}</${tag}>`;
    }).join('');
}

/**
 * Strip em/en dashes and spaced-hyphen punctuation across an HTML fragment using
 * a real HTML5 AST (parse5):
 * - Cleans visible prose text nodes AND human-readable attributes (alt, title, aria-label)
 * - Leaves <code> and <pre> content untouched (preserving CLI flags like `npm --force`)
 * - Leaves URLs (href, src), slugs, ids, and tag syntax untouched
 * - Re-serializes text and attribute values safely with & / < / > / " escaping
 */
export function stripDashesInHtml(html) {
    if (!html) return '';
    const fragment = parseFragment(String(html));
    return emitDashStrippedNodes(fragment.childNodes || [], false);
}

// ─── Title Extraction & Deny-by-Default Allowlist HTML Emitter ───────────────
/**
 * Extract the article H1/headline into metadata before inner <h1> tags and
 * SEO comments are stripped from the body.
 */
export function extractAstroTitle(html, fallback = '') {
    const src = String(html || '');
    const commentTitle = src.match(/<!--\s*ARTICLE_TITLE:\s*([\s\S]*?)\s*-->/i)?.[1];
    const h1Title = src.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const seoTitle = src.match(/<!--\s*SEO_TITLE:\s*([\s\S]*?)\s*-->/i)?.[1];
    const raw = (commentTitle || h1Title || seoTitle || fallback || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return stripDashesFromText(raw).trim();
}

// Elements dropped completely with all descendants / template content.
// Includes inner <h1> (Astro PageContent renders the single visible <h1> from metadata).
const DROP_WITH_CONTENT_TAGS = new Set([
    'h1',
    'script', 'style', 'iframe', 'object', 'embed', 'form',
    'svg', 'math', 'applet', 'template', 'noscript', 'noembed', 'noframes',
    'head', 'title', 'base', 'link', 'meta',
    'input', 'button', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'keygen', 'output',
    'canvas', 'audio', 'video', 'picture', 'source', 'track', 'map', 'area', 'param',
    'frame', 'frameset', 'dialog', 'slot', 'portal',
]);

// Deny-by-default semantic element allowlist for Astro .article-body.
// Any element NOT in ALLOWED_ASTRO_TAGS (and not in DROP_WITH_CONTENT_TAGS),
// including <div>, <span>, custom/hyphenated elements (<x-foo>), and namespaced tags (<o:p>),
// is unwrapped: its opening/closing tags and attributes are discarded and its children are emitted.
const ALLOWED_ASTRO_TAGS = new Set([
    'p', 'h2', 'h3', 'h4', 'h5', 'h6',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'blockquote', 'pre',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
    'figure', 'figcaption', 'img',
    'strong', 'b', 'em', 'i', 'code', 'a', 'br', 'hr', 'sub', 'sup',
]);

// Allowlisted semantic attributes per allowlisted tag (blocks all style, on*, srcdoc, formaction, etc.).
const GLOBAL_SAFE_ATTRS = new Set(['id', 'title', 'aria-label', 'lang']);
const TAG_SAFE_ATTRS = {
    a: new Set(['href', 'rel', 'target', ...GLOBAL_SAFE_ATTRS]),
    img: new Set(['src', 'alt', 'width', 'height', 'loading', 'decoding', ...GLOBAL_SAFE_ATTRS]),
    th: new Set(['colspan', 'rowspan', 'scope', 'headers', ...GLOBAL_SAFE_ATTRS]),
    td: new Set(['colspan', 'rowspan', 'headers', ...GLOBAL_SAFE_ATTRS]),
    ol: new Set(['start', 'reversed', 'type', ...GLOBAL_SAFE_ATTRS]),
};

// Strips all C0/C1 control characters (including \u000B, \u000C, \u0085), Unicode format chars,
// and ASCII/Unicode whitespace (including \u00A0 NBSP).
const URL_CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007F-\u00A0\u0085\u00AD\s\p{Cc}\p{Cf}\p{Z}]+/gu;

const SAFE_HREF_ALLOWLIST_RE = /^(?:https:\/\/[^/\\]|\/(?![/\\])|#|mailto:[^\s/\\])/i;
const SAFE_SRC_ALLOWLIST_RE = /^(?:https:\/\/[^/\\]|\/(?![/\\])|#|mailto:[^\s/\\]|data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$)/i;

/**
 * Fully decode HTML entities to fixpoint, strip all control and ASCII/Unicode whitespace
 * characters, and enforce a strict scheme allowlist:
 * - href: https:, root-relative / (not // or /\), #, mailto:
 * - src:  https:, root-relative / (not // or /\), #, mailto:, plus raster base64 data:image/{png,jpeg,webp,gif};base64,...
 *         (never data:text/html or data:image/svg+xml).
 * Returns the cleaned URL string if valid, or null if disallowed.
 */
function sanitizeAstroUrl(attrName, rawUrl) {
    if (rawUrl === null || rawUrl === undefined) return null;

    const attrDecoded = decodeHtmlEntitiesToFixpoint(rawUrl, { attributeMode: true });
    if (!attrDecoded.converged) return null;

    const fullDecoded = decodeHtmlEntitiesToFixpoint(rawUrl, { attributeMode: false });
    if (!fullDecoded.converged) return null;

    const cleaned = attrDecoded.value.replace(URL_CONTROL_OR_WHITESPACE_RE, '');
    const fullCheck = fullDecoded.value.replace(URL_CONTROL_OR_WHITESPACE_RE, '');
    if (!cleaned || !fullCheck) return null;

    if (
        cleaned.toLowerCase().includes('elementor-action') ||
        fullCheck.toLowerCase().includes('elementor-action')
    ) {
        return null;
    }

    const allowRe = attrName === 'src' ? SAFE_SRC_ALLOWLIST_RE : SAFE_HREF_ALLOWLIST_RE;
    if (!allowRe.test(cleaned) || !allowRe.test(fullCheck)) {
        return null;
    }

    return cleaned;
}

/**
 * Tokenize attributes inside a raw HTML tag fragment using HTML5 delimiter rules
 * (used by post-check inspection of malformed/closing tag attributes).
 */
function tokenizeHtmlAttributes(rawAttrs) {
    const tokens = [];
    const src = String(rawAttrs || '');
    const len = src.length;
    let i = 0;

    while (i < len) {
        while (i < len && /[\s/]/.test(src[i])) i++;
        if (i >= len) break;

        const nameStart = i;
        while (i < len && !/[\s=/'"<>]/.test(src[i])) i++;
        if (i === nameStart) {
            i++;
            continue;
        }
        const name = src.slice(nameStart, i).toLowerCase();

        while (i < len && /\s/.test(src[i])) i++;
        let value = '';
        let hasValue = false;
        if (i < len && src[i] === '=') {
            hasValue = true;
            i++;
            while (i < len && /\s/.test(src[i])) i++;
            if (i < len && (src[i] === '"' || src[i] === "'")) {
                const quote = src[i];
                i++;
                const valStart = i;
                while (i < len && src[i] !== quote) i++;
                value = src.slice(valStart, i);
                if (i < len && src[i] === quote) i++;
            } else {
                const valStart = i;
                while (i < len && !/[\s"'>]/.test(src[i])) i++;
                value = src.slice(valStart, i);
            }
        }
        tokens.push({ name, value, hasValue });
    }
    return tokens;
}

function emitSanitizedAstroNode(node, opts) {
    if (!node) return '';

    if (node.nodeName === '#document-fragment' || node.nodeName === '#document') {
        return (node.childNodes || []).map(c => emitSanitizedAstroNode(c, opts)).join('');
    }
    if (node.nodeName === '#comment') {
        if (opts.stripComments) return '';
        return `<!--${String(node.data || '').replace(/-->/g, '--&gt;')}-->`;
    }
    if (node.nodeName === '#text') {
        return escapeHtmlText(node.value);
    }
    if (node.nodeName === '#documentType') {
        return '';
    }

    const tag = String(node.tagName || node.nodeName || '').toLowerCase();
    if (!tag || (node.namespaceURI && node.namespaceURI !== HTML_NS)) {
        return '';
    }
    if (DROP_WITH_CONTENT_TAGS.has(tag)) {
        return '';
    }
    if (!ALLOWED_ASTRO_TAGS.has(tag)) {
        // Deny-by-default unwrap: discard unknown/custom/hyphenated/div/span tag & attrs, emit safe children
        return (node.childNodes || []).map(c => emitSanitizedAstroNode(c, opts)).join('');
    }

    const allowedSet = TAG_SAFE_ATTRS[tag] || GLOBAL_SAFE_ATTRS;
    const seen = new Set();
    const kept = [];
    let validHref = null;
    let validSrc = null;

    for (const attr of node.attrs || []) {
        if (attr.prefix || attr.namespace) continue;
        const name = String(attr.name || '').toLowerCase();
        if (!allowedSet.has(name) || seen.has(name)) continue;

        if (name === 'href' || name === 'src') {
            const safeUrl = sanitizeAstroUrl(name, attr.value);
            if (!safeUrl) continue;
            if (name === 'href') validHref = safeUrl;
            if (name === 'src') validSrc = safeUrl;
            seen.add(name);
            kept.push({ name, value: safeUrl, isBoolean: false });
        } else {
            const isBoolean = tag === 'ol' && name === 'reversed' && attr.value === '';
            seen.add(name);
            kept.push({ name, value: attr.value, isBoolean });
        }
    }

    if (tag === 'a' && !validHref) {
        return (node.childNodes || []).map(c => emitSanitizedAstroNode(c, opts)).join('');
    }
    if (tag === 'img' && !validSrc) {
        return '';
    }

    const isInternalLink = tag === 'a' && validHref.startsWith('/');
    let attrStr = '';
    for (const attr of kept) {
        if (isInternalLink && (attr.name === 'target' || attr.name === 'rel')) continue;
        if (attr.isBoolean) {
            attrStr += ' reversed';
        } else {
            attrStr += ` ${attr.name}="${escapeHtmlAttr(attr.value)}"`;
        }
    }

    if (VOID_HTML_TAGS.has(tag)) {
        return `<${tag}${attrStr} />`;
    }

    const inner = (node.childNodes || []).map(c => emitSanitizedAstroNode(c, opts)).join('');
    return `<${tag}${attrStr}>${inner}</${tag}>`;
}

function tidyBlankLinesOutsidePre(html) {
    return String(html || '')
        .split(/(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi)
        .map((chunk, idx) => {
            if (idx % 2 === 1) return chunk;
            return chunk
                .replace(/[ \t]+\n/g, '\n')
                .replace(/\n{3,}/g, '\n\n');
        })
        .join('')
        .trim();
}

/**
 * Sanitize HTML for the Astro site (.article-body) using parse5 + a deny-by-default
 * allowlist AST emitter:
 * - Strips markdown code fences and HTML comments (by default)
 * - Drops dangerous/foreign/form/metadata containers (<script>, <style>, <iframe>, <svg>, <math>, <template>, <h1>, etc.)
 * - Unwraps unknown, custom, hyphenated, <div>, and <span> tags (keeping safe children; stripped fragments can never reassemble)
 * - Enforces a strict URL scheme allowlist on href/src after fixpoint entity decoding and control/whitespace stripping
 * - Escapes every &, <, > in text nodes and &, ", <, > in attribute values (idempotent on pass 1)
 */
export function sanitizeAstroHtml(input, { stripComments = true } = {}) {
    if (!input) return '';
    const strippedFences = String(input)
        .replace(/^```(?:html)?\s*\n?/i, '')
        .replace(/\n?```\s*$/i, '');

    const fragment = parseFragment(strippedFences);
    const emitted = emitSanitizedAstroNode(fragment, { stripComments });
    return tidyBlankLinesOutsidePre(emitted);
}

// ─── Image Alt Builder & Lightweight Dimension Parser ────────────────────────
/**
 * Build image alt text.
 * - In 'wordpress' mode (default): byte-for-byte identical to original server.js logic.
 * - In 'astro' mode: full numeric/named/cp1252 entity normalization + zero em/en dashes or spaced hyphens.
 */
export function buildImageAlt(sectionTitle, image, index, focusKeyphrase = '', { outputStyle = 'wordpress' } = {}) {
    const isAstro = outputStyle === 'astro';
    const rawKp = (focusKeyphrase || '').replace(/"/g, '').trim();
    const kp = isAstro
        ? stripDashesFromText(normalizeHtmlEntities(rawKp))
            .replace(/[\u0000-\u001F\u007F-\u009F"]/g, '')
            .trim()
        : rawKp;

    const rawBase = isAstro
        ? normalizeHtmlEntities((sectionTitle || image?.alt || '').replace(/<\/?[a-zA-Z][^>]*>/g, ''))
            .replace(/[\u0000-\u001F\u007F-\u009F"]/g, '')
            .trim()
        : (sectionTitle || image?.alt || '').replace(/<[^>]+>/g, '').replace(/"/g, '').trim();
    const base = isAstro
        ? stripDashesFromText(rawBase).replace(/[\u0000-\u001F\u007F-\u009F"]/g, '').trim()
        : rawBase;

    const wantKp = kp && index % 2 === 0;
    if (!wantKp) return base || `Blog image ${index + 1}`;
    if (!base) {
        if (index === 0) return kp;
        return isAstro ? `${kp}, illustration ${index + 1}` : `${kp} — illustration ${index + 1}`;
    }
    if (base.toLowerCase().includes(kp.toLowerCase())) return base;
    return isAstro ? `${base}: ${kp}` : `${base} — ${kp}`;
}

/**
 * Decode width and height from PNG, GIF, WebP (VP8 / VP8L / VP8X), or JPEG buffers
 * with zero native dependencies. Falls back to 1280x720 (16:9 default).
 */
export function parseImageDimensions(buffer, fallback = { width: 1280, height: 720 }) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
        return { ...fallback };
    }
    try {
        // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
        if (
            buffer.length >= 24 &&
            buffer[0] === 0x89 &&
            buffer[1] === 0x50 &&
            buffer[2] === 0x4e &&
            buffer[3] === 0x47
        ) {
            const width = buffer.readUInt32BE(16);
            const height = buffer.readUInt32BE(20);
            if (width > 0 && height > 0) return { width, height };
        }

        // GIF: "GIF87a" or "GIF89a"
        if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
            const width = buffer.readUInt16LE(6);
            const height = buffer.readUInt16LE(8);
            if (width > 0 && height > 0) return { width, height };
        }

        // WebP: "RIFF" .... "WEBP"
        if (
            buffer.length >= 30 &&
            buffer.toString('ascii', 0, 4) === 'RIFF' &&
            buffer.toString('ascii', 8, 12) === 'WEBP'
        ) {
            const chunk = buffer.toString('ascii', 12, 16);
            if (chunk === 'VP8 ' && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
                const width = buffer.readUInt16LE(26) & 0x3fff;
                const height = buffer.readUInt16LE(28) & 0x3fff;
                if (width > 0 && height > 0) return { width, height };
            } else if (chunk === 'VP8L' && buffer[20] === 0x2f) {
                const b0 = buffer[21];
                const b1 = buffer[22];
                const b2 = buffer[23];
                const b3 = buffer[24];
                const width = (b0 | ((b1 & 0x3f) << 8)) + 1;
                const height = (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) + 1;
                if (width > 0 && height > 0) return { width, height };
            } else if (chunk === 'VP8X') {
                const width = (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)) + 1;
                const height = (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)) + 1;
                if (width > 0 && height > 0) return { width, height };
            }
        }

        // JPEG: FF D8 ... SOFn marker
        if (buffer[0] === 0xff && buffer[1] === 0xd8) {
            let offset = 2;
            while (offset + 9 < buffer.length) {
                if (buffer[offset] !== 0xff) {
                    offset++;
                    continue;
                }
                while (offset < buffer.length && buffer[offset] === 0xff) offset++;
                if (offset >= buffer.length) break;
                const marker = buffer[offset];
                offset++;
                if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
                    continue;
                }
                if (offset + 2 > buffer.length) break;
                const segLen = buffer.readUInt16BE(offset);
                if (segLen < 2 || offset + segLen > buffer.length) break;
                const isSof =
                    marker >= 0xc0 &&
                    marker <= 0xcf &&
                    marker !== 0xc4 &&
                    marker !== 0xc8 &&
                    marker !== 0xcc;
                if (isSof && offset + 7 <= buffer.length) {
                    const height = buffer.readUInt16BE(offset + 3);
                    const width = buffer.readUInt16BE(offset + 5);
                    if (width > 0 && height > 0) return { width, height };
                }
                offset += segLen;
            }
        }
    } catch {
        // Ignore malformed headers and return safe fallback
    }
    return { ...fallback };
}

// ─── Astro SEO / AEO / GEO Prompts & CeleriTech Truth Guardrail ─────────────
export const CELERITECH_TRUTH_GUARDRAIL = `CELERITECH TRUTH GUARDRAIL (NON-NEGOTIABLE):
- Verified offerings ONLY: CeleriTech implements SAP Business One, Enterpryze (light cloud ERP), and CeleriTech EZ solutions (EZ Starter Kit, EZ Starter for FOOD, EZ StockPro mobile WMS, EZ B2B Portal, EZ Digital-T ecommerce integration, EZ BizCom automated communications, Mobile Sales, and Keenlog Analytics), plus managed hosting, training, diagnostics, assessments, and extended support. CeleriTech is headquartered in Miami (1200 Brickell Ave) and supports bilingual English and Spanish operations across the United States and Latin America.
- NO SAP S/4HANA: CeleriTech does NOT sell, implement, or migrate to SAP S/4HANA or S/4HANA Cloud. Never recommend or offer S/4HANA.
- NO INVENTED PRICING OR ROI NUMBERS: Never invent dollar amounts, price ranges, per-user fees, license costs, or ROI percentages. When buyers ask about cost or pricing, explain verified cost drivers, user roles, scope variables, exclusions, hosting choices, and how to make vendor quotes comparable.
- NO FIXED TIMELINE PROMISES: Never promise universal launch durations (such as "go live in 4 weeks" or "implemented in 30 days"). Explain documented implementation phases and real schedule drivers: legacy data cleanliness, integration scope, and internal process-owner availability.
- NO INVENTED CUSTOMERS OR COUNTS: Never invent customer names, case studies, testimonials, customer counts, implementation counts, employee headcounts, revenue figures, or unverified office locations.
- NO UNVERIFIED PARTNER TIERS: Never claim "SAP Gold Partner", "SAP Platinum Partner", "#1 SAP Partner", or unverified awards or certifications.
- NO FDA / FSMA COMPLIANCE GUARANTEES: Lot tracking and traceability records support food-safety and recall workflows; never claim any software guarantees, ensures, or certifies automatic FDA, FSMA, HACCP, or regulatory compliance.
- HONEST COMMERCIAL FRAMING: State CeleriTech's commercial perspective transparently when comparing SAP Business One against Oracle NetSuite, QuickBooks, or other platforms, and acknowledge documented capabilities of competing systems fairly.`;

export function buildAstroPerplexityMessages(keywords, description, customization = {}) {
    return [
        {
            role: 'system',
            content: `You are a B2B ERP search strategist and SEO/AEO/GEO researcher preparing a factual, source-grounded brief for CeleriTech.

${CELERITECH_TRUTH_GUARDRAIL}

Produce a concise, evidence-grounded research brief covering:
1. BUYER INTENT & CORE QUESTION: Who asks this question (operations leaders, controllers, warehouse managers, IT leads), what exact operational problem they need solved, and the direct answer with material qualifications.
2. NATURAL ENTITIES & TERMINOLOGY: Primary query, related operational terms, synonyms, and real product/workflow entities (e.g. SAP Business One modules, lot traceability, FEFO picking, landed cost, MRP, BOM, EDI, B2B portals, trial data migration) so the writer covers the topic naturally without keyword stuffing.
3. OFFICIAL & PRIMARY SOURCES: Prioritize official product documentation (SAP Learning, SAP Help Portal, Oracle NetSuite Online Help, official government/regulatory guidance where relevant) over vendor marketing fluff or unverified pricing blogs.
4. COMPETITOR GAPS & DECISION CRITERIA: What practical verification steps, workshop tests, or quote-comparison criteria competing articles skip.
5. SUGGESTED STRUCTURE: Direct answer-first opening summary, clean descriptive or question H2/H3 outline, and comparison table criteria where helpful. Do NOT use em dashes or en dashes.`,
        },
        {
            role: 'user',
            content: `Research this B2B blog topic: "${keywords}"
Context: ${description}
Target audience: ${customization.target || 'Operations leaders, controllers, and IT managers'}
Product/service area: ${customization.product || 'SAP Business One and EZ solutions'}
Trend focus: ${customization.trends || 'None'}
Desired tone: ${customization.tone || 'Professional'}

Focus on verifiable product capabilities, concrete operational workflows, and practical evaluation criteria. Exclude any unverified dollar pricing estimates, S/4HANA claims, partner tier claims, or compliance guarantees.`,
        },
    ];
}

export function buildAstroSystemPrompt(
    keywords,
    description,
    wordCount,
    researchInsights,
    imageUrls = [],
    customization = {},
    verifiedSources = [],
) {
    const sourcesBlock = verifiedSources.length > 0
        ? `\n\nVERIFIED OUTBOUND SOURCES (the ONLY external URLs you may link to):
${verifiedSources.slice(0, 12).map((s, i) => `${i + 1}. ${s.url}${s.title ? ` (${stripDashesFromText(s.title)})` : ''}`).join('\n')}

OUTBOUND LINK RULES:
- Include 2 to 4 outbound links in the body, chosen strictly from the list above. Copy each URL verbatim; never modify, shorten, or invent URLs.
- Format with clean semantic HTML and NO inline styles: <a href="VERIFIED_URL" rel="noopener noreferrer">descriptive anchor text</a>
- Anchor text must name the specific documentation, concept, or source being cited, never "click here".
- Link each URL at most once, only where it directly supports a factual statement.\n`
        : '\n\nOUTBOUND LINK RULES:\n- Do NOT include external hyperlinks because no verified outbound source list was provided. Never invent URLs.\n';

    const researchBlock = researchInsights
        ? `\n\nRESEARCH BRIEF (use only verified facts consistent with the CeleriTech Truth Guardrail; discard any competitor pricing figures, S/4HANA mentions, partner-tier claims, or fixed timeline promises if they appear in raw search notes):
${researchInsights}
END RESEARCH BRIEF\n`
        : '';

    let imageBlock = '';
    if (imageUrls && imageUrls.length > 0) {
        imageBlock = `\n\nIMAGES AVAILABLE:
${imageUrls.map((img, i) => `Image ${i + 1}: ${img.url} (alt: "${stripDashesFromText(img.alt)}")`).join('\n')}
Insert one <figure><img src="FULL_URL_HERE" alt="descriptive dash-free alt text" width="1280" height="720" loading="lazy" decoding="async" /></figure> after each major H2 heading, with NO inline style attributes.\n`;
    }

    return `You are an expert B2B ERP editorial writer creating an SEO, AEO, and GEO optimized article for the CeleriTech Astro website.

TOPIC: ${keywords}
CONTEXT: ${description}
TARGET WORD COUNT: approximately ${wordCount} words
TARGET AUDIENCE: ${customization.target || 'Operations leaders, controllers, and IT managers'}
PRODUCT/SERVICE FOCUS: ${customization.product || 'SAP Business One and CeleriTech EZ solutions'}
TRENDS FOCUS: ${customization.trends || 'None'}
TONE: ${customization.tone || 'Professional'}

${CELERITECH_TRUTH_GUARDRAIL}
${researchBlock}${sourcesBlock}${imageBlock}
EDITORIAL, AEO & GEO WRITING RULES:
1. ANSWER-FIRST OPENING: Open the very first <p> paragraph with a direct, plain-language answer to the buyer's core question, keeping material qualifications intact. Do NOT open with curiosity-hook storytelling, dramatic anecdotes, or filler throat-clearing ("In today's fast-paced world", "When it comes to"). Do NOT force an artificial 40 to 50 word snippet formula; write as clearly and completely as the answer requires.
2. NATURAL ENTITY COVERAGE (NO KEYWORD QUOTAS): Place the primary topic naturally in ARTICLE_TITLE, SEO_TITLE, META_DESC, SLUG, and the opening paragraph. Thereafter, write for human operations and finance readers using natural entity coverage (specific ERP modules, warehouse/accounting records, verification steps, and relevant CeleriTech solutions) and natural vocabulary variation. Do NOT try to hit a fixed keyphrase-repetition count or a transition-word percentage quota.
3. ZERO EM OR EN DASHES: Never use em dashes (\u2014), en dashes (\u2013), HTML dash entities (&mdash;, &ndash;), double hyphens (--), or spaced hyphens (" - ") anywhere in titles, headings, body copy, meta descriptions, or image alt text. Use periods, commas, colons, or parentheses instead. Standard unspaced hyphens inside compound words (such as on-premises, multi-currency, or lot-tracked) are fine.
4. PRACTICAL BUYER VALUE: Structure sections around concrete operational checks, live workshop tests, comparison tables (<table>), or procurement checklists that buyers can apply immediately. Keep paragraphs concise (2 to 4 sentences).

CLEAN SEMANTIC HTML OUTPUT RULES (ASTRO CSP-SAFE):
1. Output ONLY valid, clean semantic HTML. No markdown, no code fences.
2. NO INLINE CSS: Never output style="..." attributes on ANY tag (the site enforces strict Content-Security-Policy style-src 'self').
3. NO WRAPPER DIVS OR BADGE SPANS: Do NOT wrap the article or sections in <div> tags, and do NOT emit decorative <span> badges. Output pure semantic block elements directly: <p>, <h2>, <h3>, <ul>, <ol>, <li>, <blockquote>, <table>, <thead>, <tbody>, <tr>, <th>, <td>. Inside blocks, use only <strong>, <em>, and verified <a href="..."> tags.
4. NO INNER <h1> TAG: Do NOT output an <h1> element in the HTML body (the Astro page template renders the single visible H1 from metadata). Put the full headline in the ARTICLE_TITLE comment below, and start the body directly with the answer-first opening <p> paragraph followed by <h2> sections.
5. LINKS: Include ONLY the 2 to 4 verified outbound links listed above (if any). Do NOT invent internal or external URLs; verified internal links to CeleriTech guides, solutions, and articles are added automatically in a separate step.

SEO METADATA COMMENTS (place these exact 6 HTML comments at the very top, before the opening <p>, with ZERO em/en dashes):
<!-- ARTICLE_TITLE: Clear, specific headline answering the buyer query (no dashes) -->
<!-- FOCUS_KEYPHRASE: primary 2 to 5 word topic phrase -->
<!-- SEO_TITLE: Concise search title under 60 chars (no dashes) -->
<!-- META_DESC: Direct answer-hook summary under 155 chars (no dashes) -->
<!-- SLUG: clean-lowercase-hyphenated-url-slug -->
<!-- SEO_KEYWORDS: primary phrase, related entity 1, related entity 2, workflow term -->`;
}

export function buildAstroUserPrompt({ keywords, description, wordCount, language }) {
    const langInstruction = language === 'spanish'
        ? 'IMPORTANT: Write the ENTIRE article and all metadata comments in fluent, natural business Spanish for operations, finance, and IT leaders.'
        : 'IMPORTANT: Write the ENTIRE article and all metadata comments in fluent, direct business English, even if the topic or notes include terms in another language.';

    return `Write the blog post now as clean semantic HTML (approximately ${wordCount} words).
Topic: ${keywords}
Context: ${description}
${langInstruction}

Checklist before finishing:
- Include the 6 metadata comments at the top (ARTICLE_TITLE, FOCUS_KEYPHRASE, SEO_TITLE, META_DESC, SLUG, SEO_KEYWORDS).
- Start the body directly with an answer-first <p> paragraph (no <h1>, no wrapper <div>, no style="..." attributes anywhere).
- Cover the topic through accurate operational entities and concrete verification steps rather than repeating a focus phrase on a quota.
- Double-check that every claim obeys the CeleriTech Truth Guardrail (no S/4HANA, no invented dollar prices or timelines, no invented customer names or counts, no Gold Partner claims, no FDA/FSMA compliance guarantees).
- Double-check that there are ZERO em dashes (\u2014), ZERO en dashes (\u2013), and ZERO spaced hyphens (" - ") anywhere.
- Output ONLY the metadata comments + clean semantic HTML, with no code fences and no <img> tags (images are added separately).`;
}

export function buildAstroTranslationPrompt(draftForTranslation) {
    return `Translate the following HTML blog post and its top metadata comments into fluent, natural business Spanish for operations, finance, and IT leaders in the United States and Latin America.

CRITICAL RULES:
- Output MUST be 100% in Spanish (all headings, paragraphs, list items, table cells, blockquotes, and the values inside <!-- ARTICLE_TITLE -->, <!-- FOCUS_KEYPHRASE -->, <!-- SEO_TITLE -->, <!-- META_DESC -->, <!-- SLUG -->, and <!-- SEO_KEYWORDS -->).
- Give <!-- SLUG: ... --> a clean Spanish URL slug (lowercase ASCII words separated by hyphens, no accents).
- Keep SEO_TITLE under 60 characters and META_DESC under 155 characters.
- Preserve clean semantic HTML structure: NO <h1> tags, NO <div> wrappers, NO inline style="..." attributes. Do NOT alter any existing href URLs.
- ZERO EM OR EN DASHES: Do NOT use em dashes (\u2014), en dashes (\u2013), HTML dash entities (&mdash;, &ndash;), or spaced hyphens (" - ") anywhere in Spanish headings, prose, or metadata. Use commas, colons, periods, or parentheses instead.
- Preserve all CeleriTech Truth Guardrail qualifications accurately (never introduce S/4HANA, invented prices, fixed timeline promises, unverified partner tiers, or regulatory compliance guarantees).
- Output ONLY the translated metadata comments and clean semantic HTML, with no markdown or code fences.

HTML to translate:

${draftForTranslation}`;
}

// ─── Astro Post-Check (Dashes, Truth Guardrail & HTML Contract) ──────────────
const BLOCK_BOUNDARY_TAGS = new Set([
    'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'blockquote', 'pre', 'div', 'figure', 'figcaption',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
    'hr', 'br',
]);

const NON_VISIBLE_TEXT_TAGS = new Set(['script', 'style', 'template', 'noscript', 'svg', 'math']);

function inspectAstroHtmlAst(html) {
    const htmlStr = String(html || '');
    const fragment = parseFragment(htmlStr);

    const proseChunks = [];
    const allVisibleChunks = [];
    const alts = [];
    let hasInlineStyle = false;
    let inlineStyleSample = 'style=';
    let hasInnerH1 = false;
    let hasWrapperDiv = false;
    let hasUnsafeAttrOrTag = false;

    const walk = (node, { inCode = false, inHidden = false } = {}) => {
        if (!node) return;
        if (node.nodeName === '#document-fragment' || node.nodeName === '#document') {
            for (const c of node.childNodes || []) walk(c, { inCode, inHidden });
            return;
        }
        if (node.nodeName === '#comment' || node.nodeName === '#documentType') {
            return;
        }
        if (node.nodeName === '#text') {
            if (!inHidden) {
                allVisibleChunks.push(node.value);
                if (!inCode) {
                    proseChunks.push(node.value);
                }
            }
            return;
        }

        const tag = String(node.tagName || node.nodeName || '').toLowerCase();
        const isForeign = Boolean(node.namespaceURI && node.namespaceURI !== HTML_NS);

        if (tag === 'h1') hasInnerH1 = true;
        if (tag === 'div') hasWrapperDiv = true;

        if (isForeign || DROP_WITH_CONTENT_TAGS.has(tag)) {
            if (tag !== 'h1') hasUnsafeAttrOrTag = true;
        } else if (!ALLOWED_ASTRO_TAGS.has(tag) && tag !== 'div' && tag !== 'span') {
            // Custom, hyphenated (<x-foo>), or namespaced (<o:p>) elements are not allowed in clean Astro output
            hasUnsafeAttrOrTag = true;
        }

        for (const attr of node.attrs || []) {
            const aName = String(attr.name || '').toLowerCase();
            if (aName === 'alt' || aName === 'title' || aName === 'aria-label') {
                alts.push(normalizeHtmlEntities(attr.value));
            }
            if (aName === 'style') {
                hasInlineStyle = true;
                inlineStyleSample = `<${tag} style="${attr.value}">`;
            } else if (
                aName.startsWith('on') ||
                aName === 'srcdoc' ||
                aName === 'formaction' ||
                ((aName === 'href' || aName === 'src') && !sanitizeAstroUrl(aName, attr.value))
            ) {
                hasUnsafeAttrOrTag = true;
            }
        }

        const isBlock = BLOCK_BOUNDARY_TAGS.has(tag);
        if (isBlock && !inHidden) {
            proseChunks.push('\n');
            allVisibleChunks.push('\n');
        }

        const nextInCode = inCode || tag === 'code' || tag === 'pre';
        const nextInHidden = inHidden || isForeign || NON_VISIBLE_TEXT_TAGS.has(tag);

        if (tag === 'template' && node.content) {
            walk(node.content, { inCode: true, inHidden: true });
        }
        for (const c of node.childNodes || []) {
            walk(c, { inCode: nextInCode, inHidden: nextInHidden });
        }

        if (isBlock && !inHidden) {
            proseChunks.push('\n');
            allVisibleChunks.push('\n');
        }
    };

    walk(fragment);

    // Also inspect closing tags for trailing attributes (L1: e.g. </p style="color:red" onclick="x">),
    // which HTML5 parsers discard during tree construction but violate strict HTML/CSP grep contracts.
    for (const m of htmlStr.matchAll(/<\/([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
        const rawRest = m[2] || '';
        const endAttrs = tokenizeHtmlAttributes(rawRest);
        if (endAttrs.length > 0) {
            for (const attr of endAttrs) {
                if (attr.name === 'style') {
                    hasInlineStyle = true;
                    inlineStyleSample = m[0];
                } else {
                    hasUnsafeAttrOrTag = true;
                }
            }
        }
    }

    return {
        visibleProse: normalizeHtmlEntities(proseChunks.join('')),
        allVisibleText: normalizeHtmlEntities(allVisibleChunks.join('')),
        alts,
        hasInlineStyle,
        inlineStyleSample,
        hasInnerH1,
        hasWrapperDiv,
        hasUnsafeAttrOrTag,
    };
}

const POSTCHECK_DASH_RE = new RegExp(`${UNICODE_DASH_RE_SRC}|[ \\t]+-+[ \\t]+|--+`);

/**
 * Audit Astro article HTML + metadata for:
 * - Stray em/en/Unicode dashes, numeric/named/cp1252 dash entities (with or without ';'), or spaced-hyphen punctuation
 *   (in non-code prose copy, metadata, or image alt/title/aria-label attributes)
 * - Unverified / forbidden CeleriTech claims (S/4HANA, invented currency prices, fixed timeline promises,
 *   unverified customer/company counts, unverified partner tiers, FDA/FSMA compliance guarantees)
 * - Astro HTML contract violations (inline style=, inner <h1>, wrapper <div>, custom/active tags, unsafe URLs, end-tag attrs)
 */
export function checkAstroContent({
    html = '',
    title = '',
    metaTitle = '',
    metaDescription = '',
} = {}) {
    const flags = [];
    const addFlag = (code, message, match, severity = 'warning') => {
        flags.push({
            code,
            severity,
            message,
            match: String(match || '').slice(0, 140),
        });
    };

    const inspected = inspectAstroHtmlAst(html);
    const metaSurfaces = [
        { label: 'title', text: normalizeHtmlEntities(String(title || '')) },
        { label: 'metaTitle', text: normalizeHtmlEntities(String(metaTitle || '')) },
        { label: 'metaDescription', text: normalizeHtmlEntities(String(metaDescription || '')) },
    ];

    // 1. Dash checks across body prose (excluding <code>/<pre>), metadata, and image alt/title attributes
    const bodyDashMatch = inspected.visibleProse.match(POSTCHECK_DASH_RE);
    if (bodyDashMatch) {
        addFlag('dashes', 'Body copy contains an em/en dash or spaced-hyphen punctuation.', bodyDashMatch[0], 'error');
    }
    for (const { label, text } of metaSurfaces) {
        const m = text.match(POSTCHECK_DASH_RE);
        if (m) {
            addFlag('dashes', `${label} contains an em/en dash or spaced-hyphen punctuation.`, `${label}: ${text}`, 'error');
        }
    }
    for (const alt of inspected.alts) {
        const m = alt.match(POSTCHECK_DASH_RE);
        if (m) {
            addFlag('dashes', 'Image alt/title text contains an em/en dash or spaced-hyphen punctuation.', alt, 'error');
        }
    }

    // Combined plain text (including <code>/<pre>) for truth-guardrail checks
    const combinedText = [
        ...metaSurfaces.map(s => s.text),
        inspected.allVisibleText,
        ...inspected.alts,
    ].filter(Boolean).join('\n');

    // 2. Truth Guardrail checks
    const truthRules = [
        {
            code: 's4hana',
            severity: 'error',
            re: S4HANA_RE,
            message: 'Mentions SAP S/4HANA (retired offering not sold by CeleriTech).',
        },
        {
            code: 'unverified_partner_tier',
            severity: 'error',
            re: /\b(?:sap\s+)?(?:gold|platinum|silver|premier|diamond)\s+partner(?:\s+de\s+sap)?\b|\b(?:partner|socio)\s+(?:gold|platinum|oro|platino)(?:\s+de\s+sap)?\b|#1\s+(?:sap\s+)?(?:partner|socio)/i,
            message: 'Contains an unverified SAP partner tier or ranking claim.',
        },
        {
            code: 'invented_pricing',
            severity: 'warning',
            re: /(?:US\$|USD\s*|\$|EUR\s*|€)\s*\d[\d,.]*(?:\s*(?:k|m|thousand|million|mil|millones))?\b|\b\d[\d,.]*\s*(?:USD|EUR|dollars|d[oó]lares)\b/i,
            message: 'Contains specific currency pricing figures; verify against approved sources or replace with cost drivers.',
        },
        {
            code: 'timeline_promise',
            severity: 'warning',
            re: /\b(?:go[\s-]live|implement(?:ed|ation)?|launch(?:ed)?|deploy(?:ed)?|up and running|listo|implementar(?:se)?|implementaci[oó]n|salir en vivo|salida en vivo)\s+(?:(?:takes?|tarda|dura)\s+(?:only\s+|just\s+|solo\s+)?|in(?:\s+just|\s+under|\s+as\s+little\s+as)?|within|under|en(?:\s+solo|\s+menos\s+de)?)\s*\d+(?:\s*(?:-|to|a)\s*\d+)?\s*(?:days?|weeks?|months?|business days?|d[ií]as?|semanas?|meses?)\b/i,
            message: 'Contains a fixed implementation duration claim; verify qualification or explain schedule drivers instead.',
        },
        {
            code: 'unverified_counts',
            severity: 'warning',
            re: /\b(?:\d{2,}\+|\b(?:over|more than|m[aá]s de)\s+\d{2,})\s+(?:customers?|clients?|implementations?|projects?|employees?|consultants?|offices?|countries|clientes?|implementaciones?|proyectos?|empleados?|consultores?|oficinas?|pa[ií]ses?)\b/i,
            message: 'Contains an unverified customer, project, headcount, or office count.',
        },
        {
            code: 'compliance_guarantee',
            severity: 'error',
            re: /\b(?:guarantee[sd]?|ensures?|certif(?:y|ies|ied)|automatic(?:ally)?|100%|full)\s+(?:[\w-]+\s+){0,4}?(?:fda|fsma|haccp)\s+(?:compliance|compliant)\b|\b(?:fda|fsma|haccp)[\s-]+(?:compliant|certified|approved|guaranteed)\b|\b(?:garantiza[nr]?|asegura[nr]?|certifica[nr]?|cumplimiento\s+autom[aá]tico)\s+(?:[\p{L}-]+\s+){0,5}?(?:fda|fsma|haccp)\b/iu,
            message: 'Claims guaranteed or automatic FDA/FSMA/HACCP regulatory compliance.',
        },
    ];

    for (const rule of truthRules) {
        const m = combinedText.match(rule.re);
        if (m) {
            addFlag(rule.code, rule.message, m[0], rule.severity);
        }
    }

    // 3. Astro HTML contract checks
    if (inspected.hasInlineStyle) {
        addFlag('inline_style', 'HTML contains inline style="..." attributes blocked by Astro CSP.', inspected.inlineStyleSample, 'error');
    }
    if (inspected.hasInnerH1) {
        addFlag('inner_h1', 'HTML body contains an inner <h1> tag (duplicates Astro page header H1).', '<h1>', 'error');
    }
    if (inspected.hasWrapperDiv) {
        addFlag('wrapper_div', 'HTML body contains wrapper <div> tags.', '<div>', 'error');
    }
    if (inspected.hasUnsafeAttrOrTag) {
        addFlag('unsafe_html', 'HTML body contains disallowed active tags, scripts, or event handlers.', 'unsafe_html', 'error');
    }

    return {
        ok: flags.length === 0,
        flags,
    };
}

// ─── Astro Internal Link Catalog (Read-Only GitHub API + Cache + Filter) ─────
const memoryCatalogCache = new Map();

export function clearAstroCatalogCache() {
    memoryCatalogCache.clear();
}

function normalizeRoute(route) {
    const raw = String(route || '').trim();
    if (!raw) return '';
    let path = raw;
    if (/^https?:\/\//i.test(raw)) {
        try {
            path = new URL(raw).pathname;
        } catch {
            return '';
        }
    }
    if (!path.startsWith('/')) path = `/${path}`;
    if (!path.endsWith('/')) path = `${path}/`;
    return path.replace(/\/{2,}/g, '/');
}

function slugFromRoute(route) {
    const clean = normalizeRoute(route).replace(/^\/+|\/+$/g, '');
    if (!clean) return '';
    const parts = clean.split('/');
    return parts[parts.length - 1] || '';
}

function cleanPlainSnippet(str, maxLen = 200) {
    return String(str || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&#?\w+;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function inferLangFromEntry(entry, fallbackPath = '') {
    const explicit = String(entry?.lang || '').trim().toLowerCase();
    if (explicit === 'es' || explicit === 'spanish') return 'es';
    if (explicit === 'en' || explicit === 'english') return 'en';
    const route = normalizeRoute(entry?.route);
    if (route.startsWith('/es/')) return 'es';
    if (/\/posts\/es\//i.test(fallbackPath)) return 'es';
    return 'en';
}

/**
 * Normalize raw Astro repo data structures (guides.json, pages.json,
 * articles.json, and src/data/blog/posts/**.json) into a unified catalog array,
 * dropping retired S/4HANA routes, legacy pages, and non-content utility pages.
 */
export function buildAstroCatalogFromSources({
    guides = [],
    pages = [],
    articles = [],
    authoredPosts = [],
} = {}) {
    const items = [];
    const seenRoutes = new Set();

    const pushItem = (raw, sourceKind, defaultFamily) => {
        if (!raw || typeof raw !== 'object') return;
        if (raw.legacy === true) return;

        const lang = inferLangFromEntry(raw, raw.__path || '');
        const slug = String(raw.slug || '').trim() || slugFromRoute(raw.route) || '';
        const defaultRoute = slug
            ? (lang === 'es' ? `/es/blog/${slug}/` : `/blog/${slug}/`)
            : '';
        const route = normalizeRoute(raw.route || defaultRoute);
        if (!route || route === '/' || route === '/es/inicio/') return;

        // Enforce Astro's content.ts & site.ts eligibility gates
        if (RETIRED_ASTRO_ROUTES.has(route)) return;
        if (INELIGIBLE_ASTRO_ROUTE_RE.test(route)) return;

        const family = String(raw.family || defaultFamily || '').trim();
        if (sourceKind === 'page' && !ELIGIBLE_PAGE_FAMILIES.has(family)) return;

        const title = cleanPlainSnippet(raw.title, 160);
        if (!title) return;

        // Block retired S/4HANA offers in route or title
        if (S4HANA_RE.test(route) || S4HANA_RE.test(title)) return;

        // Enforce route <-> language consistency required by Astro tests
        if (lang === 'es' && !route.startsWith('/es/')) return;
        if (lang === 'en' && route.startsWith('/es/')) return;

        if (seenRoutes.has(route)) return;
        seenRoutes.add(route);

        const sectionText = Array.isArray(raw.sections)
            ? raw.sections.slice(0, 2).map(s => `${s?.heading || ''} ${(s?.paragraphs || []).join(' ')}`).join(' ')
            : '';
        const excerpt = cleanPlainSnippet(raw.description || raw.intro || raw.hero || sectionText || raw.sourceText || '', 200);

        items.push({
            route,
            url: route,
            slug: slug || slugFromRoute(route),
            lang,
            family: family || defaultFamily,
            sourceKind,
            title,
            excerpt,
            date: String(raw.modified || raw.date || ''),
        });
    };

    for (const g of Array.isArray(guides) ? guides : []) pushItem(g, 'guide', 'guide');
    for (const p of Array.isArray(pages) ? pages : []) pushItem(p, 'page', p?.family || 'product');
    for (const post of Array.isArray(authoredPosts) ? authoredPosts : []) pushItem(post, 'authored-post', 'article');
    for (const a of Array.isArray(articles) ? articles : []) pushItem(a, 'article', 'article');

    return items;
}

function normalizeTargetLang(lang) {
    const raw = String(lang || 'en').trim().toLowerCase();
    return raw === 'es' || raw === 'spanish' ? 'es' : 'en';
}

function tokenizeQuery(query) {
    const stop = new Set([
        'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'when', 'how', 'why', 'into', 'your',
        'para', 'con', 'por', 'como', 'que', 'una', 'uno', 'los', 'las', 'del', 'sobre', 'entre',
    ]);
    const matches = String(query || '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
    return [...new Set(matches.filter(w => !stop.has(w)))];
}

function scoreCatalogItem(item, tokens) {
    let score = 0;
    if (item.family === 'product' || item.family === 'service' || item.family === 'industry') {
        score += 2;
    }
    if (!tokens.length) return score;
    const hayTitle = `${item.title} ${item.route}`.toLowerCase();
    const hayExcerpt = (item.excerpt || '').toLowerCase();
    for (const tok of tokens) {
        if (hayTitle.includes(tok)) score += 5;
        else if (hayExcerpt.includes(tok)) score += 2;
    }
    return score;
}

/**
 * Filter Astro link catalog strictly by matching language ('en' or 'es'),
 * excluding the current post's slug/route, and ordering targets so buyer guides
 * and topically matching product/service/industry pages lead the catalog window.
 */
export function filterAstroLinkCatalog(
    catalog = [],
    {
        lang = 'en',
        excludeSlug = '',
        excludeRoute = '',
        query = '',
        limit = null,
    } = {},
) {
    const targetLang = normalizeTargetLang(lang);
    const normExcludeRoute = excludeRoute ? normalizeRoute(excludeRoute) : '';
    const normExcludeSlug = String(excludeSlug || '').trim().toLowerCase();
    const tokens = tokenizeQuery(query);

    const matching = (Array.isArray(catalog) ? catalog : []).filter((item) => {
        if (!item || !item.title) return false;
        const route = normalizeRoute(item.route || item.url);
        if (!route) return false;
        if (RETIRED_ASTRO_ROUTES.has(route) || INELIGIBLE_ASTRO_ROUTE_RE.test(route)) return false;
        if (S4HANA_RE.test(route) || S4HANA_RE.test(item.title)) return false;

        const itemLang = inferLangFromEntry(item);
        if (itemLang !== targetLang) return false;
        if (targetLang === 'es' && !route.startsWith('/es/')) return false;
        if (targetLang === 'en' && route.startsWith('/es/')) return false;

        if (normExcludeRoute && route === normExcludeRoute) return false;
        const itemSlug = String(item.slug || slugFromRoute(route)).toLowerCase();
        if (normExcludeSlug && itemSlug === normExcludeSlug) return false;

        return true;
    }).map(item => ({
        ...item,
        route: normalizeRoute(item.route || item.url),
        url: normalizeRoute(item.route || item.url),
        _score: scoreCatalogItem(item, tokens),
    }));

    const byScoreThenDate = (a, b) =>
        (b._score - a._score) ||
        String(b.date || '').localeCompare(String(a.date || '')) ||
        a.route.localeCompare(b.route);

    const guides = matching.filter(i => i.sourceKind === 'guide' || i.family === 'guide').sort(byScoreThenDate);
    const moneyPages = matching.filter(i => i.sourceKind === 'page' && i.family !== 'guide').sort(byScoreThenDate);
    const posts = matching.filter(i => i.sourceKind === 'authored-post' || (i.sourceKind === 'article' || (i.family === 'article' && i.sourceKind !== 'page'))).sort(byScoreThenDate);

    // Build a balanced top-25 window (all buyer guides first, then top matching
    // product/service/industry pages, then top matching blog posts), followed by
    // the remaining valid same-language targets so no eligible item is dropped.
    const topWindow = [
        ...guides.slice(0, 6),
        ...moneyPages.slice(0, 13),
        ...posts.slice(0, 8),
    ];
    const picked = new Set(topWindow.map(i => i.route));
    const remainder = [...guides, ...moneyPages, ...posts].filter(i => !picked.has(i.route));

    const ordered = [...topWindow, ...remainder].map(({ _score, ...clean }) => clean);
    if (typeof limit === 'number' && limit > 0) {
        return ordered.slice(0, limit);
    }
    return ordered;
}

// ─── Read-Only GitHub Contents Fetcher ───────────────────────────────────────
function encodeRepoPath(filePath) {
    return String(filePath || '')
        .replace(/^\/+/, '')
        .split('/')
        .map(encodeURIComponent)
        .join('/');
}

async function fetchGitHubJsonFile(fetchFn, { repo, ref, path, token, timeoutMs = 12000 }) {
    const url = `https://api.github.com/repos/${repo}/contents/${encodeRepoPath(path)}?ref=${encodeURIComponent(ref)}`;
    const headers = {
        // vnd.github.raw+json returns raw file content up to 100 MB (critical because
        // pages.json is ~2.4 MB and articles.json is ~1.4 MB, exceeding the 1 MB base64 envelope).
        Accept: 'application/vnd.github.raw+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'CeleriTech-BlogStudio-Reader',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchFn(url, { method: 'GET', headers, signal: controller.signal });
        if (!res || res.status === 404) return null;
        if (!res.ok) {
            throw new Error(`GitHub GET ${path} HTTP ${res.status}`);
        }
        const text = await res.text();
        if (!text) return null;
        const parsed = JSON.parse(text);
        // Also support standard GitHub Contents JSON envelope ({ content, encoding: 'base64' })
        // if returned by a test mock or proxy.
        if (
            parsed &&
            !Array.isArray(parsed) &&
            typeof parsed === 'object' &&
            parsed.encoding === 'base64' &&
            typeof parsed.content === 'string'
        ) {
            const decoded = Buffer.from(parsed.content.replace(/\s+/g, ''), 'base64').toString('utf-8');
            return JSON.parse(decoded);
        }
        return parsed;
    } finally {
        clearTimeout(timer);
    }
}

async function fetchGitHubDirectoryListing(fetchFn, { repo, ref, path, token, timeoutMs = 10000 }) {
    const url = `https://api.github.com/repos/${repo}/contents/${encodeRepoPath(path)}?ref=${encodeURIComponent(ref)}`;
    const headers = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'CeleriTech-BlogStudio-Reader',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchFn(url, { method: 'GET', headers, signal: controller.signal });
        if (!res || res.status === 404) return [];
        if (!res.ok) return [];
        const data = await res.json();
        return Array.isArray(data) ? data : [];
    } finally {
        clearTimeout(timer);
    }
}

async function fetchAuthoredBlogPosts(fetchFn, { repo, ref, token, timeoutMs = 10000 }) {
    const rootEntries = await fetchGitHubDirectoryListing(fetchFn, {
        repo,
        ref,
        path: 'src/data/blog/posts',
        token,
        timeoutMs,
    });
    if (!rootEntries.length) return [];

    const jsonPaths = [];
    for (const entry of rootEntries) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.type === 'file' && typeof entry.path === 'string' && entry.path.endsWith('.json')) {
            jsonPaths.push(entry.path);
        } else if (entry.type === 'dir' && typeof entry.path === 'string') {
            const subEntries = await fetchGitHubDirectoryListing(fetchFn, {
                repo,
                ref,
                path: entry.path,
                token,
                timeoutMs,
            });
            for (const sub of subEntries) {
                if (sub?.type === 'file' && typeof sub.path === 'string' && sub.path.endsWith('.json')) {
                    jsonPaths.push(sub.path);
                }
            }
        }
    }

    const posts = [];
    const BATCH_SIZE = 8;
    for (let i = 0; i < jsonPaths.length; i += BATCH_SIZE) {
        const batch = jsonPaths.slice(i, i + BATCH_SIZE);
        const loaded = await Promise.all(
            batch.map(async (p) => {
                try {
                    const doc = await fetchGitHubJsonFile(fetchFn, { repo, ref, path: p, token, timeoutMs });
                    return doc && typeof doc === 'object' ? { ...doc, __path: p } : null;
                } catch {
                    return null;
                }
            }),
        );
        for (const doc of loaded) {
            if (doc) posts.push(doc);
        }
    }
    return posts;
}

/**
 * Fetch the Astro internal link catalog (guides.json, pages.json, articles.json,
 * and src/data/blog/posts) read-only via the GitHub Contents API, cached for 15 min.
 * Degrades gracefully to [] on missing credentials or network errors.
 */
export async function fetchAstroLinkCatalog({
    repo = process.env.ASTRO_GITHUB_REPO || DEFAULT_ASTRO_REPO,
    ref = process.env.ASTRO_GITHUB_REF || DEFAULT_ASTRO_REF,
    token = process.env.ASTRO_GITHUB_TOKEN || '',
    fetchFn = globalThis.fetch,
    cache = null,
    ttlMs = DEFAULT_CATALOG_TTL_MS,
    forceRefresh = false,
} = {}) {
    const cacheKey = `orbit_astro_catalog:${repo}@${ref}`;
    const now = Date.now();

    if (!forceRefresh) {
        const mem = memoryCatalogCache.get(cacheKey);
        if (mem && mem.expiresAt > now) {
            return mem.items;
        }
        if (cache?.get) {
            try {
                const raw = await cache.get(cacheKey);
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                if (Array.isArray(parsed) && parsed.length > 0) {
                    memoryCatalogCache.set(cacheKey, { items: parsed, expiresAt: now + ttlMs });
                    return parsed;
                }
            } catch {
                // Fall through to fresh GitHub fetch
            }
        }
    }

    try {
        const [guides, pages, articles, authoredPosts] = await Promise.all([
            fetchGitHubJsonFile(fetchFn, { repo, ref, path: 'src/data/guides/guides.json', token }),
            fetchGitHubJsonFile(fetchFn, { repo, ref, path: 'src/data/site/pages.json', token }),
            fetchGitHubJsonFile(fetchFn, { repo, ref, path: 'src/data/site/articles.json', token }),
            fetchAuthoredBlogPosts(fetchFn, { repo, ref, token }),
        ]);

        const catalog = buildAstroCatalogFromSources({
            guides: guides || [],
            pages: pages || [],
            articles: articles || [],
            authoredPosts: authoredPosts || [],
        });

        if (catalog.length > 0) {
            memoryCatalogCache.set(cacheKey, { items: catalog, expiresAt: now + ttlMs });
            if (cache?.set) {
                try {
                    await cache.set(cacheKey, catalog, Math.max(1, Math.round(ttlMs / 1000)));
                } catch {
                    // Cache persistence failure is non-fatal
                }
            }
        }

        return catalog;
    } catch (err) {
        console.error('fetchAstroLinkCatalog error:', err.message);
        return [];
    }
}
