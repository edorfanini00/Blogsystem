// ═══════════════════════════════════════════════════════════════════════════
// Astro-safe SEO / AEO / GEO writer & internal link catalog (PR 2)
// Active ONLY when OUTPUT_STYLE=astro. Default OUTPUT_STYLE=wordpress leaves
// legacy WordPress generation byte-for-byte unchanged.
// ═══════════════════════════════════════════════════════════════════════════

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

// ─── Dash Detection & Normalization ──────────────────────────────────────────
const HTML_DASH_ENTITY_RE = /&(?:mdash|#8212|#x2014);|&(?:ndash|#8211|#x2013);|&(?:#8213|#x2015);/gi;

function decodeDashEntities(str) {
    return String(str || '')
        .replace(/&(?:mdash|#8212|#x2014);/gi, '\u2014')
        .replace(/&(?:ndash|#8211|#x2013);/gi, '\u2013')
        .replace(/&(?:#8213|#x2015);/gi, '\u2015');
}

/**
 * Normalize em dashes (—), en dashes (–), horizontal bars (―), HTML dash entities,
 * double hyphens (--), and spaced hyphens (" - ") out of customer-facing text,
 * while preserving normal unspaced hyphens inside compound words and numbers
 * (e.g. "sap-business-one", "on-premises", "multi-currency", "15-30").
 */
export function stripDashesFromText(input, { preserveEdgeSeparator = false } = {}) {
    if (!input) return '';
    let out = decodeDashEntities(input);

    // 1. Numeric ranges with en/em dash -> plain unspaced hyphen (e.g. "15–30" -> "15-30").
    out = out.replace(/(\d)[ \t]*[\u2013\u2014\u2015][ \t]*(\d)/g, '$1-$2');

    // 2. Unspaced en-dash between letters (compound modifier like "US–LatAm" or "cost–benefit") -> plain hyphen.
    out = out.replace(/([\p{L}])\u2013([\p{L}])/gu, '$1-$2');

    // 3. Spaced en/em dashes, spaced hyphens (" - ", " -- "), or multi-hyphens ("--") -> comma pause.
    out = out.replace(/[ \t]+(?:[\u2013\u2014\u2015]+|-+)[ \t]+/g, ', ');

    // 4. Unspaced em-dash / horizontal bar / double-hyphen between words -> comma pause.
    out = out.replace(/([\p{L}\p{N})\]"'])(?:[\u2014\u2015]+|--+)([\p{L}\p{N}(\["'])/gu, '$1, $2');

    if (!preserveEdgeSeparator) {
        // Leading / trailing stray dashes or double-hyphens at string boundaries
        out = out.replace(/^[ \t]*(?:[\u2013\u2014\u2015]+|--+)[ \t]*/g, '');
        out = out.replace(/[ \t]*(?:[\u2013\u2014\u2015]+|--+)[ \t]*$/g, '');
    }

    // 5. Any remaining stray em/en/horizontal-bar dashes or double-hyphens anywhere
    out = out.replace(/[ \t]*(?:[\u2013\u2014\u2015]+|--+)[ \t]*/g, ', ');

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

const INLINE_CLOSE_TAG_RE = /^<\/(?:strong|b|em|i|a|code|mark|u|s|small|sub|sup|abbr|cite|q|time|span)\b/i;
const INLINE_OPEN_TAG_RE = /^<(?:strong|b|em|i|a|code|mark|u|s|small|sub|sup|abbr|cite|q|time|span)\b/i;

export function escapeHtmlAttr(val) {
    return String(val ?? '')
        .replace(/&(?!(?:amp|lt|gt|quot|#39|#x[0-9a-f]+|#\d+);)/gi, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Strip em/en dashes and spaced-hyphen punctuation across an HTML fragment:
 * cleans visible text nodes AND human-readable tag attributes (alt, title, aria-label),
 * while leaving URLs (href, src), slugs, ids, and tag syntax untouched.
 */
export function stripDashesInHtml(html) {
    if (!html) return '';
    // Quote-aware tag & comment splitter so '>' inside quoted attributes never splits a tag.
    const tokenRe = /(<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:[^>"']|"[^"]*"|'[^']*')*>)/g;
    const parts = String(html).split(tokenRe);

    const out = parts.map((part, idx) => {
        if (!part) return '';
        if (part.startsWith('<!--')) return part;
        if (part.startsWith('<') && part.endsWith('>')) {
            return part.replace(
                /\b(alt|title|aria-label)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
                (_m, attr, dq, sq) => {
                    const val = dq !== undefined ? dq : sq;
                    const cleaned = escapeHtmlAttr(stripDashesFromText(val).trim());
                    return `${attr}="${cleaned}"`;
                },
            );
        }

        const prevTag = parts[idx - 1] || '';
        const nextTag = parts[idx + 1] || '';
        const afterInline = INLINE_CLOSE_TAG_RE.test(prevTag);
        const beforeInline = INLINE_OPEN_TAG_RE.test(nextTag);
        const decoded = decodeDashEntities(part);

        // Inter-tag sole dash or double-hyphen (e.g. <strong>Label</strong>—<em>value</em> or <strong>A</strong>--<em>B</em>)
        if (/^[ \t]*(?:[\u2013\u2014\u2015]+|--+)[ \t]*$/.test(decoded)) {
            if (afterInline || beforeInline) {
                return ', ';
            }
            return '';
        }

        let textPart = decoded;
        let prefixComma = false;
        let suffixComma = false;

        if (afterInline && /^[ \t]*(?:[\u2013\u2014\u2015]+|--+|[ \t]+-+[ \t]+)[ \t]*/.test(textPart)) {
            textPart = textPart.replace(/^[ \t]*(?:[\u2013\u2014\u2015]+|--+|-+)[ \t]*/, '');
            prefixComma = true;
        }
        if (beforeInline && /[ \t]*(?:[\u2013\u2014\u2015]+|--+|[ \t]+-+[ \t]+)[ \t]*$/.test(textPart)) {
            textPart = textPart.replace(/[ \t]*(?:[\u2013\u2014\u2015]+|--+|-+)[ \t]*$/, '');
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
        return cleaned;
    }).join('');

    // Clean any ", </p>" or "<p>, " edge artifacts created across block tag boundaries
    return out
        .replace(/(<(?:p|h[1-6]|li|blockquote|td|th)\b(?:[^>"']|"[^"]*"|'[^']*')*>)\s*,\s+/gi, '$1')
        .replace(/\s*,\s*(<\/(?:p|h[1-6]|li|blockquote|td|th)>)/gi, '$1');
}

// ─── Title Extraction & Clean Semantic HTML Sanitizer ────────────────────────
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

const VOID_HTML_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img',
    'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// Allowlisted semantic attributes per tag for clean Astro HTML (blocks all style,
// on*, srcdoc, formaction, data-elementor-*, and slash/quote attribute smuggling).
const GLOBAL_SAFE_ATTRS = new Set(['id', 'title', 'aria-label', 'lang']);
const TAG_SAFE_ATTRS = {
    a: new Set(['href', 'rel', 'target', ...GLOBAL_SAFE_ATTRS]),
    img: new Set(['src', 'alt', 'width', 'height', 'loading', 'decoding', ...GLOBAL_SAFE_ATTRS]),
    th: new Set(['colspan', 'rowspan', 'scope', 'headers', ...GLOBAL_SAFE_ATTRS]),
    td: new Set(['colspan', 'rowspan', 'headers', ...GLOBAL_SAFE_ATTRS]),
    ol: new Set(['start', 'reversed', 'type', ...GLOBAL_SAFE_ATTRS]),
};

function decodeHtmlAttrEntities(val) {
    return String(val || '')
        .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16) || 0))
        .replace(/&#([0-9]+);?/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10) || 0))
        .replace(/&colon;/gi, ':')
        .replace(/&tab;/gi, '\t')
        .replace(/&newline;/gi, '\n')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, '&');
}

function isUnsafeUrlValue(rawUrl) {
    const normalized = decodeHtmlAttrEntities(rawUrl)
        .replace(/[\x00-\x20]+/g, '')
        .toLowerCase();
    return (
        !normalized ||
        normalized.startsWith('javascript:') ||
        normalized.startsWith('vbscript:') ||
        normalized.startsWith('data:text/html') ||
        normalized.includes('elementor-action')
    );
}

/**
 * Tokenize attributes inside an HTML opening tag using HTML5 delimiter rules
 * (both whitespace and '/' act as attribute separators outside quotes).
 */
function tokenizeHtmlAttributes(rawAttrs) {
    const tokens = [];
    const src = String(rawAttrs || '');
    const len = src.length;
    let i = 0;

    while (i < len) {
        // Skip whitespace and HTML5 '/' attribute separators
        while (i < len && /[\s/]/.test(src[i])) i++;
        if (i >= len) break;

        // Read attribute name
        const nameStart = i;
        while (i < len && !/[\s=/'"<>]/.test(src[i])) i++;
        if (i === nameStart) {
            i++;
            continue;
        }
        const name = src.slice(nameStart, i).toLowerCase();

        // Skip whitespace before optional '='
        while (i < len && /\s/.test(src[i])) i++;
        let value = '';
        let hasValue = false;
        if (i < len && src[i] === '=') {
            hasValue = true;
            i++; // consume '='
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

function cleanTagAttributes(tagName, rawAttrs) {
    if (!rawAttrs) return '';
    const lowerTag = tagName.toLowerCase();
    const allowedSet = TAG_SAFE_ATTRS[lowerTag] || GLOBAL_SAFE_ATTRS;
    const parsed = tokenizeHtmlAttributes(rawAttrs);
    if (!parsed.length) return '';

    const kept = [];
    const seen = new Set();
    let hrefValue = null;

    for (const attr of parsed) {
        if (!allowedSet.has(attr.name) || seen.has(attr.name)) continue;
        if (attr.name === 'href' || attr.name === 'src') {
            if (isUnsafeUrlValue(attr.value)) continue;
            if (attr.name === 'href') hrefValue = attr.value;
        }
        seen.add(attr.name);
        kept.push(attr);
    }

    const isInternalLink = lowerTag === 'a' && typeof hrefValue === 'string' && hrefValue.trim().startsWith('/');
    const serialized = [];
    for (const attr of kept) {
        if (isInternalLink && (attr.name === 'target' || attr.name === 'rel')) continue;
        if (!attr.hasValue && attr.name === 'reversed') {
            serialized.push(' reversed');
        } else {
            serialized.push(` ${attr.name}="${escapeHtmlAttr(decodeHtmlAttrEntities(attr.value))}"`);
        }
    }
    return serialized.join('');
}

/**
 * Sanitize HTML for the Astro site (.article-body):
 * - Strips markdown code fences
 * - Strips <script>, <style>, <iframe>, <object>, <embed>, <form>, <svg>, <math>, <input>, <link>, <meta>, <base>, etc.
 * - Strips inner <h1>...</h1> (Astro PageContent renders the single visible <h1>)
 * - Unwraps wrapper <div> and presentational <span> tags
 * - Neutralizes javascript:/vbscript:/elementor-action hrefs and srcs (including '/' and entity smuggling)
 * - Allowlists clean semantic attributes (guaranteeing zero inline style="..." and zero on*= handlers)
 * - Strips HTML comments by default
 */
export function sanitizeAstroHtml(input, { stripComments = true } = {}) {
    if (!input) return '';
    let html = String(input)
        .replace(/^```(?:html)?\s*\n?/i, '')
        .replace(/\n?```\s*$/i, '');

    if (stripComments) {
        html = html.replace(/<!--[\s\S]*?-->/g, '');
    }

    const qAttrs = `(?:[^>"']|"[^"]*"|'[^']*')*`;

    // 1. Remove dangerous container tags and their entire contents
    html = html.replace(
        new RegExp(`<(script|style|iframe|object|embed|form|svg|math|applet|template|noscript)(?:[\\s/]${qAttrs})?>[\\s\\S]*?<\\/\\1\\s*>`, 'gi'),
        '',
    );
    // Catch unclosed / self-closing dangerous tags, metadata injection tags, and form controls
    html = html.replace(
        new RegExp(`<\\/?(?:script|style|iframe|object|embed|form|svg|math|applet|template|noscript|input|button|textarea|select|option|link|meta|base)(?:[\\s/]${qAttrs})?>`, 'gi'),
        '',
    );

    // 2. Strip inner <h1>...</h1> completely
    html = html.replace(new RegExp(`<h1(?:[\\s/]${qAttrs})?>[\\s\\S]*?<\\/h1\\s*>`, 'gi'), '');
    html = html.replace(new RegExp(`<\\/?h1(?:[\\s/]${qAttrs})?>`, 'gi'), '');

    // 3. Unwrap all wrapper <div> and presentational <span> tags
    html = html.replace(new RegExp(`<\\/?(?:div|span)(?:[\\s/]${qAttrs})?>`, 'gi'), '');

    // 4. Clean attributes on all remaining opening / self-closing HTML tags (quote-aware & '/' separator-aware)
    html = html.replace(
        new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)(${qAttrs})>`, 'g'),
        (full, tag, rawRest) => {
            if (rawRest && !/^[\s/]/.test(rawRest)) return full;
            const isVoid = VOID_HTML_TAGS.has(tag.toLowerCase());
            const attrsPart = isVoid ? rawRest.replace(/\/\s*$/, '') : rawRest;
            const cleanedAttrs = cleanTagAttributes(tag, attrsPart);
            const suffix = isVoid ? ' />' : '>';
            return `<${tag}${cleanedAttrs}${suffix}`;
        },
    );

    // 5. Unwrap any <a> tags without a valid href, and drop <img> tags without a valid src
    html = html.replace(/<a(?:\s+(?!href=)[a-z0-9-]+="[^"]*")*\s*>([\s\S]*?)<\/a\s*>/gi, '$1');
    html = html.replace(/<img(?:\s+(?!src=)[a-z0-9-]+="[^"]*")*\s*\/?>/gi, '');

    // 6. Tidy blank lines
    html = html
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    return html;
}

// ─── Image Alt Builder & Lightweight Dimension Parser ────────────────────────
/**
 * Build image alt text.
 * - In 'wordpress' mode (default): byte-for-byte identical to original server.js logic.
 * - In 'astro' mode: zero em/en dashes or spaced hyphens in alt text.
 */
export function buildImageAlt(sectionTitle, image, index, focusKeyphrase = '', { outputStyle = 'wordpress' } = {}) {
    const isAstro = outputStyle === 'astro';
    const rawKp = (focusKeyphrase || '').replace(/"/g, '').trim();
    const kp = isAstro
        ? stripDashesFromText(decodeHtmlAttrEntities(rawKp)).replace(/["]/g, '').trim()
        : rawKp;

    const rawBase = isAstro
        ? decodeHtmlAttrEntities((sectionTitle || image?.alt || '').replace(/<\/?[a-zA-Z][^>]*>/g, '')).replace(/"/g, '').trim()
        : (sectionTitle || image?.alt || '').replace(/<[^>]+>/g, '').replace(/"/g, '').trim();
    const base = isAstro ? stripDashesFromText(rawBase).replace(/"/g, '').trim() : rawBase;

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
function extractVisibleTextAndAlts(html) {
    const src = String(html || '');
    const alts = [];
    for (const m of src.matchAll(/<([a-zA-Z][a-zA-Z0-9:]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
        for (const attr of tokenizeHtmlAttributes(m[2])) {
            if (attr.name === 'alt' || attr.name === 'title' || attr.name === 'aria-label') {
                alts.push(decodeHtmlAttrEntities(attr.value));
            }
        }
    }
    const visibleText = src
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ');
    return { visibleText, alts };
}

/**
 * Audit Astro article HTML + metadata for:
 * - Stray em/en dashes, dash HTML entities, or spaced-hyphen punctuation (in copy, meta, or alt text)
 * - Unverified / forbidden CeleriTech claims (S/4HANA, invented currency prices, fixed timeline promises,
 *   unverified customer/company counts, unverified partner tiers, FDA/FSMA compliance guarantees)
 * - Astro HTML contract violations (inline style=, inner <h1>, wrapper <div>, unsafe tags/handlers)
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

    const { visibleText, alts } = extractVisibleTextAndAlts(html);
    const metaSurfaces = [
        { label: 'title', text: String(title || '') },
        { label: 'metaTitle', text: String(metaTitle || '') },
        { label: 'metaDescription', text: String(metaDescription || '') },
    ];
    const dashRe = /[\u2013\u2014\u2015]|&(?:mdash|ndash|#8211|#8212|#8213|#x2013|#x2014|#x2015);|[ \t]+-+[ \t]+|--+/i;

    // 1. Dash checks across body copy, metadata, and image alt attributes
    const bodyDashMatch = visibleText.match(dashRe) || String(html || '').match(HTML_DASH_ENTITY_RE);
    if (bodyDashMatch) {
        addFlag('dashes', 'Body copy contains an em/en dash or spaced-hyphen punctuation.', bodyDashMatch[0], 'error');
    }
    for (const { label, text } of metaSurfaces) {
        const m = text.match(dashRe);
        if (m) {
            addFlag('dashes', `${label} contains an em/en dash or spaced-hyphen punctuation.`, `${label}: ${text}`, 'error');
        }
    }
    for (const alt of alts) {
        const m = alt.match(dashRe);
        if (m) {
            addFlag('dashes', 'Image alt/title text contains an em/en dash or spaced-hyphen punctuation.', alt, 'error');
        }
    }

    // Combined plain text for truth-guardrail checks
    const combinedText = [
        title,
        metaTitle,
        metaDescription,
        visibleText,
        ...alts,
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

    // 3. Astro HTML contract checks (quote-aware & HTML5 '/' attribute-separator aware)
    const htmlStr = String(html || '');
    let hasInlineStyle = false;
    let inlineStyleSample = 'style=';
    let hasUnsafeAttrOrTag = /<\/?(?:script|iframe|form|input|style|object|embed|svg|math|applet|template|noscript|button|textarea|select|link|meta|base)(?:[\s/>]|$)/i.test(htmlStr);

    for (const m of htmlStr.matchAll(/<([a-zA-Z][a-zA-Z0-9:]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
        const rawRest = m[2] || '';
        if (rawRest && !/^[\s/]/.test(rawRest)) continue;
        for (const attr of tokenizeHtmlAttributes(rawRest)) {
            if (attr.name === 'style') {
                hasInlineStyle = true;
                inlineStyleSample = m[0];
            } else if (
                attr.name.startsWith('on') ||
                attr.name === 'srcdoc' ||
                attr.name === 'formaction' ||
                ((attr.name === 'href' || attr.name === 'src') && isUnsafeUrlValue(attr.value))
            ) {
                hasUnsafeAttrOrTag = true;
            }
        }
    }

    if (hasInlineStyle) {
        addFlag('inline_style', 'HTML contains inline style="..." attributes blocked by Astro CSP.', inlineStyleSample, 'error');
    }
    if (/<h1(?:[\s/>]|$)/i.test(htmlStr)) {
        addFlag('inner_h1', 'HTML body contains an inner <h1> tag (duplicates Astro page header H1).', '<h1>', 'error');
    }
    if (/<div(?:[\s/>]|$)/i.test(htmlStr)) {
        addFlag('wrapper_div', 'HTML body contains wrapper <div> tags.', '<div>', 'error');
    }
    if (hasUnsafeAttrOrTag) {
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
    repo = process.env.ASTRO_GITHUB_REPO || process.env.GITHUB_REPO || DEFAULT_ASTRO_REPO,
    ref = process.env.ASTRO_GITHUB_REF || process.env.GITHUB_REF_NAME || DEFAULT_ASTRO_REF,
    token = process.env.ASTRO_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '',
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
