import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Prevent server.js from binding TCP port 3001 when imported in unit tests.
process.env.BLOG_STUDIO_NO_LISTEN = '1';

import {
    resolveOutputStyle,
    normalizeHtmlEntities,
    escapeHtmlAttr,
    stripDashesFromText,
    stripDashesInHtml,
    extractAstroTitle,
    sanitizeAstroHtml,
    buildImageAlt,
    parseImageDimensions,
    buildAstroSystemPrompt,
    buildAstroUserPrompt,
    checkAstroContent,
    buildAstroCatalogFromSources,
    filterAstroLinkCatalog,
    fetchAstroLinkCatalog,
    clearAstroCatalogCache,
} from '../server/astroWriter.js';

import {
    buildSystemPrompt,
    injectImagesIntoBlogHtml,
    parseSeoMeta,
    sanitizeArticleLinks,
    linkAnchorInParagraphs,
    insertNetworkLinks,
    generateBlogCore,
    slugify,
} from '../server/server.js';

// Helper: minimal valid 24-byte PNG header with explicit width x height
function makePngHeaderBuffer(width, height) {
    const buf = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
}

test('resolveOutputStyle defaults strictly to wordpress unless OUTPUT_STYLE=astro', () => {
    assert.equal(resolveOutputStyle(undefined, {}), 'wordpress');
    assert.equal(resolveOutputStyle(undefined, { OUTPUT_STYLE: '' }), 'wordpress');
    assert.equal(resolveOutputStyle(undefined, { OUTPUT_STYLE: 'wordpress' }), 'wordpress');
    assert.equal(resolveOutputStyle(undefined, { OUTPUT_STYLE: 'unknown' }), 'wordpress');
    assert.equal(resolveOutputStyle(undefined, { PUBLISH_TARGET: 'github-astro' }), 'wordpress');
    assert.equal(resolveOutputStyle(undefined, { OUTPUT_STYLE: 'astro' }), 'astro');
    assert.equal(resolveOutputStyle(undefined, { OUTPUT_STYLE: ' ASTRO ' }), 'astro');
    assert.equal(resolveOutputStyle('astro', { OUTPUT_STYLE: 'wordpress' }), 'astro');
});

test('sanitizeAstroHtml strips inline styles, wrapper divs, inner h1, comments, and unsafe markup', () => {
    const dirtyHtml = [
        '```html',
        '<!-- ARTICLE_TITLE: SAP Business One implementation timeline: realistic phases -->',
        '<!-- SEO_TITLE: SAP Business One implementation timeline -->',
        '<div style="max-width:780px;margin:0 auto;padding:40px 20px;">',
        '  <h1 style="color:#FF8300;font-size:2.4em;">SAP Business One implementation timeline: realistic phases</h1>',
        '  <p style="font-family:Inter;margin-bottom:20px;"><span style="background:#FF8300;color:#fff;">Pro tip:</span> A realistic timeline depends on scope, data quality, and testing.</p>',
        '  <script>window.__xss = true;</script>',
        '  <iframe src="https://evil.example/frame"></iframe>',
        '  <form action="/submit"><input type="text" name="email" /></form>',
        '  <h2 style=\'color:#FF8300\' onclick="alert(1)">Blueprint and data readiness</h2>',
        '  <p id="tight"style="color:red"onmouseover="alert(2)">Compare <a href="javascript:alert(1)" style="color:red">unsafe link</a>, <a href="&#x6a;avascript:alert(3)">encoded unsafe</a>, <a/href="&#x6a;avascript:alert(4)">slash unsafe</a>, and <a href="/resources/sap-business-one-implementation-cost/" target="_blank" rel="noopener" style="color:#FF8300;">cost drivers</a> plus <a href="https://learning.sap.com/courses/implementing-sap-business-one" style="color:#FF8300;" rel="noopener noreferrer">SAP methodology</a>.</p>',
        '  <p/style="color:red">Slash style paragraph.</p>',
        '  <p id="x"/style="color:red"/onclick="alert(1)">Slash chained attributes.</p>',
        '  <p title="a > b" style="color:red" onclick="alert(1)">Quoted greater-than attribute.</p>',
        '  <p style=>Empty unquoted style.</p>',
        '  <svg onload="alert(1)"><circle cx="10" cy="10" r="5" /></svg><link rel="stylesheet" href="https://evil.example/x.css" />',
        '  <div class="cta-box" style="border-top:2px solid #FF8300;"><h3>Next step</h3><p>Prepare one sample item list where style="self" is discussed in prose.</p></div>',
        '</div>',
        '```',
    ].join('\n');

    const title = extractAstroTitle(dirtyHtml, 'Fallback Title');
    assert.equal(title, 'SAP Business One implementation timeline: realistic phases');

    const clean = sanitizeAstroHtml(dirtyHtml);
    assert.doesNotMatch(clean, /<h1\b/i);
    assert.doesNotMatch(clean, /<\/?(?:div|span|script|iframe|form|input|style|svg|math|link|meta|base)\b/i);
    assert.doesNotMatch(clean, /<!--/);
    assert.doesNotMatch(clean, /<[^>]+(?:style\s*=|on[a-z]+\s*=|javascript:|&#x6a;)/i);
    assert.equal(checkAstroContent({ html: clean }).ok, true);

    // Semantic elements, anchor text of unwrapped unsafe links, and prose content remain intact
    assert.match(clean, /^<p>Pro tip: A realistic timeline depends on scope, data quality, and testing\.<\/p>/);
    assert.match(clean, /<h2>Blueprint and data readiness<\/h2>/);
    assert.match(clean, /<p id="tight">Compare unsafe link, encoded unsafe, slash unsafe, and <a href="\/resources\/sap-business-one-implementation-cost\/">cost drivers<\/a>/);
    assert.match(clean, /<p>Slash style paragraph\.<\/p>/);
    assert.match(clean, /<p id="x">Slash chained attributes\.<\/p>/);
    assert.match(clean, /<p title="a &gt; b">Quoted greater-than attribute\.<\/p>/);
    assert.match(clean, /<p>Empty unquoted style\.<\/p>/);
    assert.match(clean, /<a href="https:\/\/learning\.sap\.com\/courses\/implementing-sap-business-one" rel="noopener noreferrer">SAP methodology<\/a>/);
    assert.match(clean, /where style="self" is discussed in prose\./);
});

test('stripDashesFromText and stripDashesInHtml eliminate em/en dashes and spaced hyphens while preserving URLs and compound words', () => {
    assert.equal(
        stripDashesFromText('SAP Business One — realistic launch – 15–30 users - multi-currency &mdash; on-premises'),
        'SAP Business One, realistic launch, 15-30 users, multi-currency, on-premises',
    );
    assert.equal(
        stripDashesFromText('Tracks lots—without spreadsheets—across US–LatAm warehouses.'),
        'Tracks lots, without spreadsheets, across US-LatAm warehouses.',
    );

    const htmlWithDashes = [
        '<h2>Warehouse control — receiving &ndash; FEFO picking</h2>',
        '<p>Clean open lots - especially cold-chain items — before cutover. Visit <a href="https://docs.oracle.com/en/cloud/saas/netsuite--help/article—1.html" title="NetSuite — lot docs">Oracle docs</a>.</p>',
        '<p><strong>Scope driver</strong> - warehouse handheld count and <strong>Data quality</strong>—<em>trial migration</em>.</p>',
        '<p><strong>Answer</strong>—SAP Business One and Answer—<strong>SAP Business One</strong> and <strong>Check</strong>--before buying.</p>',
        '<figure><img src="data:image/png;base64,AAA--BBB" alt="FEFO picking — SAP Business One – warehouse" width="1280" height="720" /></figure>',
    ].join('\n');

    const stripped = stripDashesInHtml(htmlWithDashes);

    // Zero em/en dashes, dash entities, double hyphens, or spaced hyphens in visible copy or alt/title attributes
    assert.doesNotMatch(stripped.replace(/href="[^"]*"/g, '').replace(/src="[^"]*"/g, ''), /[\u2013\u2014\u2015]|&(?:mdash|ndash);| - |--+/i);

    // URLs with double hyphens or special characters are untouched
    assert.match(stripped, /href="https:\/\/docs\.oracle\.com\/en\/cloud\/saas\/netsuite--help\/article—1\.html"/);
    assert.match(stripped, /src="data:image\/png;base64,AAA--BBB"/);

    // Compound hyphenated words, unspaced inline-tag borders, and cleaned alt/title attributes are preserved cleanly
    assert.match(stripped, /cold-chain items, before cutover/);
    assert.match(stripped, /alt="FEFO picking, SAP Business One, warehouse"/);
    assert.match(stripped, /title="NetSuite, lot docs"/);
    assert.match(stripped, /<strong>Scope driver<\/strong>, warehouse handheld count/);
    assert.match(stripped, /<strong>Data quality<\/strong>, <em>trial migration<\/em>/);
    assert.match(stripped, /<p><strong>Answer<\/strong>, SAP Business One and Answer, <strong>SAP Business One<\/strong> and <strong>Check<\/strong>, before buying\.<\/p>/);
});

test('buildImageAlt and injectImagesIntoBlogHtml eliminate dashes and inline styles in astro mode while preserving wordpress mode', () => {
    const img = { url: 'data:image/png;base64,AAAA', alt: 'Warehouse scanner — cold storage', width: 1600, height: 900 };

    // Astro mode: zero em/en dashes across all branches
    const astroAlt0 = buildImageAlt('Lot tracking – receiving', img, 0, 'SAP Business One — food', { outputStyle: 'astro' });
    const astroAlt1 = buildImageAlt('Cycle counts — handhelds', img, 1, 'SAP Business One', { outputStyle: 'astro' });
    const astroAlt2NoBase = buildImageAlt('', { url: 'x', alt: '' }, 2, 'SAP Business One', { outputStyle: 'astro' });
    assert.equal(astroAlt0, 'Lot tracking, receiving: SAP Business One, food');
    assert.equal(astroAlt1, 'Cycle counts, handhelds');
    assert.equal(astroAlt2NoBase, 'SAP Business One, illustration 3');
    assert.doesNotMatch([astroAlt0, astroAlt1, astroAlt2NoBase].join(' '), /[\u2013\u2014]| - /);

    // WordPress mode: byte-for-byte legacy em-dash behavior
    const wpAlt0 = buildImageAlt('Lot tracking', img, 0, 'SAP Business One', { outputStyle: 'wordpress' });
    const wpAlt2NoBase = buildImageAlt('', { url: 'x', alt: '' }, 2, 'SAP Business One', { outputStyle: 'wordpress' });
    assert.equal(wpAlt0, 'Lot tracking — SAP Business One');
    assert.equal(wpAlt2NoBase, 'SAP Business One — illustration 3');

    // HTML injection comparison (including H2 containing '>' passed through sanitizeAstroHtml)
    const body = '<p>Answer first.</p><h2>Orders > 500 lines</h2><p>Details.</p>';
    const h2Matches = [...body.matchAll(/<h2[^>]*>(.*?)<\/h2>/gi)];
    const sectionTitles = h2Matches.map(m => m[1]);

    const astroInjected = sanitizeAstroHtml(
        injectImagesIntoBlogHtml(body, [img], h2Matches, sectionTitles, 'SAP Business One', { outputStyle: 'astro' }),
    );
    assert.match(astroInjected, /<figure><img src="data:image\/png;base64,AAAA" alt="Orders &gt; 500 lines: SAP Business One" width="1600" height="900" loading="lazy" decoding="async" \/><\/figure>/);
    assert.doesNotMatch(astroInjected, /Orders \/>/);
    assert.doesNotMatch(astroInjected, /style=/i);
    assert.doesNotMatch(astroInjected, /[\u2013\u2014]/);

    // PNG header dimension parser check
    assert.deepEqual(parseImageDimensions(makePngHeaderBuffer(1500, 1001)), { width: 1500, height: 1001 });
    assert.deepEqual(parseImageDimensions(Buffer.from('not-an-image')), { width: 1280, height: 720 });
});

test('Astro prompt enforces answer-first, natural entities (no Yoast quotas), truth guardrail, and post-check flags violations', () => {
    const sysPrompt = buildAstroSystemPrompt(
        'SAP Business One implementation timeline',
        'Guide for 20-user distributors',
        1500,
        'SAP methodology lists preparation, blueprint, realization, final preparation, and go-live.',
        [],
        { target: 'Operations leaders', product: 'SAP Business One', tone: 'Professional' },
        [{ url: 'https://learning.sap.com/courses/implementing-sap-business-one', title: 'Implementing SAP Business One' }],
    );
    const userPrompt = buildAstroUserPrompt({
        keywords: 'SAP Business One implementation timeline',
        description: 'Guide for 20-user distributors',
        wordCount: 1500,
        language: 'english',
    });

    assert.match(sysPrompt, /ANSWER-FIRST OPENING/);
    assert.match(sysPrompt, /NATURAL ENTITY COVERAGE \(NO KEYWORD QUOTAS\)/);
    assert.match(sysPrompt, /NO SAP S\/4HANA/);
    assert.match(sysPrompt, /NO INVENTED PRICING/);
    assert.match(sysPrompt, /NO UNVERIFIED PARTNER TIERS/);
    assert.match(sysPrompt, /NO FDA \/ FSMA COMPLIANCE GUARANTEES/);
    assert.doesNotMatch(sysPrompt, /AT LEAST \d+ times/i);
    assert.doesNotMatch(sysPrompt, /third of your sentences/i);
    assert.doesNotMatch(userPrompt, /NON-NEGOTIABLE: the exact focus keyphrase must appear/i);

    // Post-check must flag every forbidden claim category and dash surface
    const violating = checkAstroContent({
        title: 'Why CeleriTech — an SAP Gold Partner — migrates to S/4HANA',
        metaTitle: 'S/4HANA migration – $45,000',
        metaDescription: 'Go live in 4 weeks - guaranteed.',
        html: [
            '<div style="max-width:780px"><h1>Duplicate H1</h1>',
            '<p>Join 500+ customers who pay $45,000 to go live in 4 weeks with SAP S/4HANA.</p>',
            '<p>Our ERP guarantees FSMA compliance for every importer.</p>',
            '<img src="/media/test.webp" alt="Cold storage — lot tracking" width="1280" height="720" />',
            '</div>',
        ].join('\n'),
    });
    assert.equal(violating.ok, false);
    const codes = new Set(violating.flags.map(f => f.code));
    for (const expected of [
        'dashes',
        's4hana',
        'unverified_partner_tier',
        'invented_pricing',
        'timeline_promise',
        'unverified_counts',
        'compliance_guarantee',
        'inline_style',
        'inner_h1',
        'wrapper_div',
    ]) {
        assert.ok(codes.has(expected), `Expected post-check to flag "${expected}", got: ${[...codes].join(', ')}`);
    }

    // Clean, truthfully qualified Astro content passes with zero flags
    const compliant = checkAstroContent({
        title: 'SAP Business One implementation timeline: what sets a realistic launch date',
        metaTitle: 'SAP Business One implementation timeline',
        metaDescription: 'Understand how data quality, integrations, and user testing determine a realistic SAP Business One launch schedule.',
        html: [
            '<p>A realistic SAP Business One implementation timeline depends on scope, legacy data cleanliness, integrations, and internal process-owner availability.</p>',
            '<h2>Why data migration drives the critical path</h2>',
            '<figure><img src="data:image/png;base64,AAAA" alt="Data migration workshop: SAP Business One" width="1280" height="720" loading="lazy" decoding="async" /></figure>',
            '<p>Lot traceability records support food-safety recall drills, though software alone is not a compliance certification.</p>',
        ].join('\n'),
    });
    assert.equal(compliant.ok, true, JSON.stringify(compliant.flags));
    assert.deepEqual(compliant.flags, []);

    // Post-check also catches HTML5 '/' and quoted-'>' attribute smuggling and Spanish socio/timeline variants
    const smuggledCheck = checkAstroContent({
        html: '<p/style="color:red">A</p><p title="a > b" onclick="alert(1)">B</p><p>Somos socio Gold de SAP y puedes salir en vivo en 3 semanas.</p>',
    });
    const smuggledCodes = new Set(smuggledCheck.flags.map(f => f.code));
    assert.ok(smuggledCodes.has('inline_style'));
    assert.ok(smuggledCodes.has('unsafe_html'));
    assert.ok(smuggledCodes.has('unverified_partner_tier'));
    assert.ok(smuggledCodes.has('timeline_promise'));
});

test('fetchAstroLinkCatalog reads GitHub API read-only with caching and filterAstroLinkCatalog filters strictly by language', async () => {
    clearAstroCatalogCache();

    const fixtures = {
        'src/data/guides/guides.json': [
            {
                route: '/resources/sap-business-one-implementation-cost/',
                lang: 'en',
                family: 'guide',
                title: 'What determines SAP Business One implementation cost?',
                intro: 'Cost drivers, roles, hosting, and scope variables.',
                modified: '2026-12-05',
            },
            {
                route: '/es/recursos/costo-implementacion-sap-business-one/',
                lang: 'es',
                family: 'guide',
                title: '¿Qué determina el costo de implementación de SAP Business One?',
                intro: 'Factores de alcance, usuarios y alojamiento.',
                modified: '2026-12-05',
            },
        ],
        'src/data/site/pages.json': [
            {
                route: '/warehouse-management-ez-stockpro/',
                lang: 'en',
                family: 'product',
                title: 'EZ StockPro',
                intro: 'Mobile warehouse management for SAP Business One.',
            },
            {
                route: '/es/gestion-de-almacenes-ez-stockpro/',
                lang: 'es',
                family: 'product',
                title: 'EZ StockPro almacenes',
                intro: 'Gestión móvil de almacenes para SAP Business One.',
            },
            {
                route: '/implementation-projects-sap-business-one/',
                lang: 'en',
                family: 'service',
                title: 'SAP Business One implementation',
                intro: 'Project delivery and process mapping.',
            },
            // Retired / ineligible pages that MUST be excluded automatically
            {
                route: '/sap-s4-hana-cloud/',
                lang: 'en',
                family: 'product',
                title: 'SAP S/4HANA Cloud',
                intro: 'Retired offer.',
            },
            {
                route: '/es/sap-s4-hana-cloud-2/',
                lang: 'es',
                family: 'product',
                title: 'SAP S/4HANA CLOUD',
                intro: 'Oferta retirada.',
            },
            {
                route: '/retail/',
                lang: 'en',
                family: 'industry',
                title: 'Retail',
                intro: 'Retired retail page.',
            },
            {
                route: '/subscribe-to-our-newsletter/',
                lang: 'en',
                family: 'utility-form',
                legacy: true,
                title: 'Newsletter',
            },
        ],
        'src/data/site/articles.json': [
            {
                route: '/blog/why-companies-still-use-excel-after-buying-an-erp/',
                lang: 'en',
                family: 'article',
                title: 'Why Companies Still Use Excel After Buying an ERP',
                intro: 'Adoption and workflow gaps after go-live.',
                date: '2026-07-27T13:26:36',
            },
            {
                route: '/es/blog/por-que-las-empresas-siguen-usando-excel/',
                lang: 'es',
                family: 'article',
                title: 'Por qué las empresas siguen usando Excel después de comprar un ERP',
                intro: 'Brechas de adopción y procesos.',
                date: '2026-07-27T13:26:36',
            },
        ],
        'src/data/blog/posts': [
            { type: 'dir', name: 'en', path: 'src/data/blog/posts/en' },
            { type: 'dir', name: 'es', path: 'src/data/blog/posts/es' },
        ],
        'src/data/blog/posts/en': [
            { type: 'file', name: 'sap-business-one-data-migration-checklist.json', path: 'src/data/blog/posts/en/sap-business-one-data-migration-checklist.json' },
        ],
        'src/data/blog/posts/es': [
            { type: 'file', name: 'lista-migracion-datos-sap-business-one.json', path: 'src/data/blog/posts/es/lista-migracion-datos-sap-business-one.json' },
        ],
        'src/data/blog/posts/en/sap-business-one-data-migration-checklist.json': {
            route: '/blog/sap-business-one-data-migration-checklist/',
            lang: 'en',
            family: 'article',
            title: 'SAP Business One data migration checklist',
            intro: 'Cleaning items, balances, and open lots before go-live.',
            date: '2026-12-07',
        },
        'src/data/blog/posts/es/lista-migracion-datos-sap-business-one.json': {
            route: '/es/blog/lista-migracion-datos-sap-business-one/',
            lang: 'es',
            family: 'article',
            title: 'Lista de verificación para migración de datos a SAP Business One',
            intro: 'Artículos, saldos y lotes abiertos.',
            date: '2026-12-07',
        },
    };

    const requests = [];
    const mockFetch = async (url, init = {}) => {
        requests.push({ url, method: init.method || 'GET', headers: init.headers || {} });
        assert.equal(init.method, 'GET', 'GitHub catalog fetch must be strictly read-only GET');
        const parsedUrl = new URL(url);
        const match = parsedUrl.pathname.match(/\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/);
        const repoPath = match ? decodeURIComponent(match[1]) : '';
        if (!(repoPath in fixtures)) {
            return { ok: false, status: 404, text: async () => 'Not Found', json: async () => ({}) };
        }
        const payload = fixtures[repoPath];
        return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(payload),
            json: async () => payload,
        };
    };

    const catalog = await fetchAstroLinkCatalog({
        repo: 'edorfanini00/celeritech-website-remake',
        ref: 'main',
        token: 'test-readonly-token',
        fetchFn: mockFetch,
    });

    assert.ok(requests.length > 0);
    const countAfterFirstFetch = requests.length;

    // Second call hits 15-min cache with zero HTTP calls
    const cachedCatalog = await fetchAstroLinkCatalog({
        repo: 'edorfanini00/celeritech-website-remake',
        ref: 'main',
        token: 'test-readonly-token',
        fetchFn: mockFetch,
    });
    assert.equal(requests.length, countAfterFirstFetch, 'Expected cached catalog to make zero additional GitHub requests');
    assert.deepEqual(cachedCatalog, catalog);

    // Filter for English: strictly EN routes, zero /es/ routes, zero retired S/4HANA/retail/utility routes, guide prioritized first
    const enTargets = filterAstroLinkCatalog(catalog, {
        lang: 'en',
        excludeSlug: 'why-companies-still-use-excel-after-buying-an-erp',
        query: 'SAP Business One warehouse implementation cost',
    });
    assert.ok(enTargets.length >= 4);
    assert.equal(enTargets[0].route, '/resources/sap-business-one-implementation-cost/');
    for (const item of enTargets) {
        assert.equal(item.lang, 'en');
        assert.equal(item.route.startsWith('/es/'), false, `Unexpected ES route in EN targets: ${item.route}`);
        assert.doesNotMatch(item.route, /s4-hana|retail|newsletter|why-companies-still-use-excel/i);
    }
    assert.ok(enTargets.some(i => i.route === '/blog/sap-business-one-data-migration-checklist/'));
    assert.ok(enTargets.some(i => i.route === '/warehouse-management-ez-stockpro/'));

    // Filter for Spanish: strictly /es/ routes, zero EN routes, Spanish guide prioritized first
    const esTargets = filterAstroLinkCatalog(catalog, {
        lang: 'es',
        query: 'SAP Business One almacenes costo implementación',
    });
    assert.ok(esTargets.length >= 4);
    assert.equal(esTargets[0].route, '/es/recursos/costo-implementacion-sap-business-one/');
    for (const item of esTargets) {
        assert.equal(item.lang, 'es');
        assert.equal(item.route.startsWith('/es/'), true, `Unexpected EN route in ES targets: ${item.route}`);
        assert.doesNotMatch(item.route, /s4-hana/i);
    }
    assert.ok(esTargets.some(i => i.route === '/es/blog/lista-migracion-datos-sap-business-one/'));
    assert.ok(esTargets.some(i => i.route === '/es/gestion-de-almacenes-ez-stockpro/'));
});

test('generateBlogCore in default wordpress mode produces byte-for-byte unchanged output and still uploads to WP', async () => {
    const prevEnv = {
        OUTPUT_STYLE: process.env.OUTPUT_STYLE,
        WORDPRESS_URL: process.env.WORDPRESS_URL,
        WORDPRESS_USERNAME: process.env.WORDPRESS_USERNAME,
        WORDPRESS_APP_PASSWORD: process.env.WORDPRESS_APP_PASSWORD,
    };
    delete process.env.OUTPUT_STYLE;
    process.env.WORDPRESS_URL = 'https://celeritech.biz';
    process.env.WORDPRESS_USERNAME = 'wp-editor';
    process.env.WORDPRESS_APP_PASSWORD = 'wp-mock-app-password';

    try {
        let wpUploadCalls = 0;
        let astroCatalogCalls = 0;
        const capturedClaudeCalls = [];

        const wpDraftEn = [
            '<!-- FOCUS_KEYPHRASE: ERP adoption -->',
            '<!-- SEO_TITLE: ERP adoption — how to stop spreadsheet drift -->',
            '<!-- META_DESC: Improve ERP adoption across warehouse and finance teams — without spreadsheet workarounds. -->',
            '<!-- SLUG: erp-adoption-stop-spreadsheet-drift -->',
            '<!-- SEO_KEYWORDS: ERP adoption, warehouse workflows, finance controls -->',
            '<div style="max-width:780px;margin:0 auto;padding:40px 20px;">',
            '<h1 style="color:#FF8300;">ERP adoption — how to stop spreadsheet drift</h1>',
            '<p style="margin-bottom:20px;">Strong ERP adoption starts on the warehouse floor — where teams record real inventory moves and review <a href="https://learning.sap.com/products/business-one" style="color:#FF8300;">SAP Business One</a> plus <a href="https://invented.example/404">hallucinated link</a>.</p>',
            '<h2 style="color:#FF8300;">Role ownership</h2>',
            '<p style="margin-bottom:20px;">Assign clear process owners for inventory controls and monthly reconciliations.</p>',
            '</div>',
        ].join('\n');

        const wpDraftEs = [
            '<!-- FOCUS_KEYPHRASE: adopción de ERP -->',
            '<!-- SEO_TITLE: Adopción de ERP — cómo evitar hojas sueltas -->',
            '<!-- META_DESC: Mejore la adopción de ERP en almacén y finanzas — sin depender de hojas manuales. -->',
            '<!-- SLUG: adopcion-de-erp-evitar-hojas-sueltas -->',
            '<!-- SEO_KEYWORDS: adopción de ERP, almacén, finanzas -->',
            '<div style="max-width:780px;margin:0 auto;padding:40px 20px;">',
            '<h1 style="color:#FF8300;">Adopción de ERP — cómo evitar hojas sueltas</h1>',
            '<p style="margin-bottom:20px;">La adopción de ERP empieza en el piso de almacén — con controles de inventario reales.</p>',
            '<h2 style="color:#FF8300;">Responsables por proceso</h2>',
            '<p style="margin-bottom:20px;">Defina responsables claros para controles de inventario y cierres mensuales.</p>',
            '</div>',
        ].join('\n');

        const result = await generateBlogCore(
            {
                keywords: 'ERP adoption',
                description: 'Stopping spreadsheet workarounds',
                wordCount: 850,
                imageCount: 1,
                target: 'Operations leaders',
                product: 'SAP Business One',
                tone: 'professional',
                language: 'both',
            },
            {
                deps: {
                    runPerplexityResearch: async () => ({
                        brief: 'Research brief on ERP adoption.',
                        sources: [{ url: 'https://learning.sap.com/products/business-one', title: 'SAP Business One' }],
                    }),
                    callClaude: async (params) => {
                        capturedClaudeCalls.push(params);
                        const prompt = params.messages[0].content;
                        if (params.system) {
                            return { content: [{ text: wpDraftEn }] };
                        }
                        if (prompt.startsWith('Translate the following HTML blog post to Spanish.')) {
                            return { content: [{ text: wpDraftEs }] };
                        }
                        if (prompt.includes('image generation prompts')) {
                            return { content: [{ text: '["Modern warehouse supervisor reviewing tablet inventory"]' }] };
                        }
                        if (prompt.includes('SEO interlinking specialist')) {
                            if (prompt.includes('controles de inventario')) {
                                return { content: [{ text: '[{"anchor":"controles de inventario","url":"https://celeritech.biz/blog/warehouse-controls/"}]' }] };
                            }
                            return { content: [{ text: '[{"anchor":"inventory controls","url":"https://celeritech.biz/blog/warehouse-controls/"}]' }] };
                        }
                        throw new Error(`Unexpected Claude prompt: ${prompt.slice(0, 80)}`);
                    },
                    generateBlogImage: async (prompt) => ({
                        buffer: makePngHeaderBuffer(1280, 720),
                        mimeType: 'image/png',
                        alt: prompt,
                    }),
                    uploadImageToWordPress: async (_img, altText) => {
                        wpUploadCalls++;
                        return {
                            id: 901,
                            url: 'https://celeritech.biz/wp-content/uploads/2026/12/blog-1.jpg',
                            alt: altText,
                        };
                    },
                    fetchWordPressPosts: async () => [
                        {
                            id: 501,
                            url: 'https://celeritech.biz/blog/warehouse-controls/',
                            slug: 'warehouse-controls',
                            title: 'Warehouse Controls Guide',
                            excerpt: 'Cycle counting and bin accuracy.',
                        },
                    ],
                    fetchAstroLinkCatalog: async () => {
                        astroCatalogCalls++;
                        return [];
                    },
                },
            },
        );

        assert.equal(wpUploadCalls, 1, 'WordPress mode must upload generated media to WordPress');
        assert.equal(astroCatalogCalls, 0, 'WordPress mode must not call Astro link catalog');

        // Verify writer call received the exact original WordPress system prompt & Yoast quota user message
        const writerCall = capturedClaudeCalls.find(c => Boolean(c.system));
        assert.equal(
            writerCall.system,
            buildSystemPrompt(
                'ERP adoption',
                'Stopping spreadsheet workarounds',
                850,
                'Research brief on ERP adoption.',
                [],
                { target: 'Operations leaders', product: 'SAP Business One', trends: '', tone: 'Professional' },
                [{ url: 'https://learning.sap.com/products/business-one', title: 'SAP Business One' }],
            ),
        );
        assert.match(writerCall.messages[0].content, /NON-NEGOTIABLE: the exact focus keyphrase must appear in the body text at least 5 separate times/);

        const expectedEnHtml = [
            '<!-- FOCUS_KEYPHRASE: ERP adoption -->',
            '<!-- SEO_TITLE: ERP adoption — how to stop spreadsheet drift -->',
            '<!-- META_DESC: Improve ERP adoption across warehouse and finance teams — without spreadsheet workarounds. -->',
            '<!-- SLUG: erp-adoption-stop-spreadsheet-drift -->',
            '<!-- SEO_KEYWORDS: ERP adoption, warehouse workflows, finance controls -->',
            '<div style="max-width:780px;margin:0 auto;padding:40px 20px;">',
            '<h1 style="color:#FF8300;">ERP adoption — how to stop spreadsheet drift</h1>',
            '<p style="margin-bottom:20px;">Strong ERP adoption starts on the warehouse floor — where teams record real inventory moves and review <a href="https://learning.sap.com/products/business-one" style="color:#FF8300;">SAP Business One</a> plus hallucinated link.</p>',
            '<h2 style="color:#FF8300;">Role ownership</h2>',
            '<img src="https://celeritech.biz/wp-content/uploads/2026/12/blog-1.jpg" alt="Role ownership — ERP adoption" style="width:100%;height:auto;margin:32px 0 24px;display:block;border-radius:12px;" />',
            '',
            '<p style="margin-bottom:20px;">Assign clear process owners for <a href="https://celeritech.biz/blog/warehouse-controls/" style="color:#FF8300;text-decoration:underline;font-weight:600;">inventory controls</a> and monthly reconciliations.</p>',
            '</div>',
        ].join('\n');

        const expectedEsHtml = [
            '<!-- FOCUS_KEYPHRASE: adopción de ERP -->',
            '<!-- SEO_TITLE: Adopción de ERP — cómo evitar hojas sueltas -->',
            '<!-- META_DESC: Mejore la adopción de ERP en almacén y finanzas — sin depender de hojas manuales. -->',
            '<!-- SLUG: adopcion-de-erp-evitar-hojas-sueltas -->',
            '<!-- SEO_KEYWORDS: adopción de ERP, almacén, finanzas -->',
            '<div style="max-width:780px;margin:0 auto;padding:40px 20px;">',
            '<h1 style="color:#FF8300;">Adopción de ERP — cómo evitar hojas sueltas</h1>',
            '<p style="margin-bottom:20px;">La adopción de ERP empieza en el piso de almacén — con <a href="https://celeritech.biz/blog/warehouse-controls/" style="color:#FF8300;text-decoration:underline;font-weight:600;">controles de inventario</a> reales.</p>',
            '<h2 style="color:#FF8300;">Responsables por proceso</h2>',
            '<img src="https://celeritech.biz/wp-content/uploads/2026/12/blog-1.jpg" alt="Responsables por proceso — adopción de ERP" style="width:100%;height:auto;margin:32px 0 24px;display:block;border-radius:12px;" />',
            '',
            '<p style="margin-bottom:20px;">Defina responsables claros para controles de inventario y cierres mensuales.</p>',
            '</div>',
        ].join('\n');

        // Exact byte-for-byte result object assertion (including exact key set)
        assert.deepEqual(result, {
            title: 'ERP adoption — how to stop spreadsheet drift',
            content: expectedEnHtml,
            htmlContent: expectedEnHtml,
            metaTitle: 'ERP adoption — how to stop spreadsheet drift',
            metaDescription: 'Improve ERP adoption across warehouse and finance teams — without spreadsheet workarounds.',
            seoKeywords: ['ERP adoption', 'warehouse workflows', 'finance controls'],
            focusKeyphrase: 'ERP adoption',
            slug: 'erp-adoption-stop-spreadsheet-drift',
            images: [
                {
                    id: 901,
                    url: 'https://celeritech.biz/wp-content/uploads/2026/12/blog-1.jpg',
                    alt: 'Modern warehouse supervisor reviewing tablet inventory',
                },
            ],
            featuredMediaId: 901,
            imageNotice: null,
            spanishHtmlContent: expectedEsHtml,
            spanishTitle: 'Adopción de ERP — cómo evitar hojas sueltas',
            spanishNotice: null,
            spanishSeo: {
                seoTitle: 'Adopción de ERP — cómo evitar hojas sueltas',
                metaDesc: 'Mejore la adopción de ERP en almacén y finanzas — sin depender de hojas manuales.',
                seoKeywords: ['adopción de ERP', 'almacén', 'finanzas'],
                focusKeyphrase: 'adopción de ERP',
                slug: 'adopcion-de-erp-evitar-hojas-sueltas',
            },
        });
    } finally {
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

test('generateBlogCore in OUTPUT_STYLE=astro mode skips WP media upload, sanitizes HTML/dashes, and links same-language Astro routes', async () => {
    const prevEnv = {
        OUTPUT_STYLE: process.env.OUTPUT_STYLE,
        WORDPRESS_URL: process.env.WORDPRESS_URL,
        WORDPRESS_USERNAME: process.env.WORDPRESS_USERNAME,
        WORDPRESS_APP_PASSWORD: process.env.WORDPRESS_APP_PASSWORD,
    };
    process.env.OUTPUT_STYLE = 'astro';
    // Even with WP credentials configured, astro mode MUST skip WP media upload and WP post fetch!
    process.env.WORDPRESS_URL = 'https://celeritech.biz';
    process.env.WORDPRESS_USERNAME = 'wp-editor';
    process.env.WORDPRESS_APP_PASSWORD = 'wp-mock-app-password';

    try {
        let wpUploadCalls = 0;
        let wpFetchPostsCalls = 0;
        let astroCatalogCalls = 0;
        const interlinkPrompts = [];

        const astroDraftEn = [
            '<!-- ARTICLE_TITLE: Mobile warehouse management for SAP Business One — receiving and FEFO picking -->',
            '<!-- FOCUS_KEYPHRASE: mobile warehouse management -->',
            '<!-- SEO_TITLE: Mobile warehouse management for SAP Business One -->',
            '<!-- META_DESC: Test barcode receiving, lot validation, and FEFO picking — before choosing a mobile warehouse layer. -->',
            '<!-- SLUG: mobile-warehouse-management-sap-business-one -->',
            '<!-- SEO_KEYWORDS: mobile warehouse management, SAP Business One, EZ StockPro, FEFO picking -->',
            '<div style="max-width:780px">',
            '<h1 style="color:#FF8300;">Mobile warehouse management for SAP Business One — receiving and FEFO picking</h1>',
            '<p style="margin-bottom:20px;">Core <a href="https://learning.sap.com/courses/managing-logistics-in-sap-business-one" style="color:#FF8300;">SAP Business One logistics</a> tracks inventory ledgers — while a mobile warehouse layer brings barcode validation to the floor, unlike <a href="https://celeritech.biz/invented-hallucinated-url/">invented internal link</a>.</p>',
            '<h2 style="color:#FF8300;">Testing receiving – lot expiry and handheld scanning</h2>',
            '<p>Run one live container receipt using handheld barcode scanning and verify fooddistributor requirements with your warehouse team.</p>',
            '</div>',
        ].join('\n');

        const astroDraftEs = [
            '<!-- ARTICLE_TITLE: Gestión móvil de almacenes para SAP Business One — recepción y picking FEFO -->',
            '<!-- FOCUS_KEYPHRASE: gestión móvil de almacenes -->',
            '<!-- SEO_TITLE: Gestión móvil de almacenes para SAP Business One -->',
            '<!-- META_DESC: Evalúe recepción con código de barras, lotes y picking FEFO — antes de elegir su capa móvil. -->',
            '<!-- SLUG: gestion-movil-almacenes-sap-business-one -->',
            '<!-- SEO_KEYWORDS: gestión móvil de almacenes, SAP Business One, EZ StockPro, picking FEFO -->',
            '<div style="max-width:780px">',
            '<h1>Gestión móvil de almacenes para SAP Business One — recepción y picking FEFO</h1>',
            '<p>SAP Business One registra el inventario contable — mientras que una capa móvil lleva la lectura de códigos de barras al piso del almacén.</p>',
            '<h2 style="color:#FF8300;">Recepción – lotes y escaneo móvil</h2>',
            '<p>Ejecute una recepción real con escaneo móvil de almacén y valide los requisitos para distribuidores de alimentos con su equipo.</p>',
            '</div>',
        ].join('\n');

        const mockAstroCatalog = buildAstroCatalogFromSources({
            guides: [
                {
                    route: '/resources/erp-requirements-food-distributors/',
                    lang: 'en',
                    family: 'guide',
                    title: 'ERP requirements for food distributors',
                    intro: 'Lot tracking, FEFO, and landed cost.',
                },
                {
                    route: '/es/recursos/requisitos-erp-distribuidores-alimentos/',
                    lang: 'es',
                    family: 'guide',
                    title: 'Requisitos de ERP para distribuidores de alimentos',
                    intro: 'Trazabilidad de lotes y FEFO.',
                },
            ],
            pages: [
                {
                    route: '/warehouse-management-ez-stockpro/',
                    lang: 'en',
                    family: 'product',
                    title: 'EZ StockPro',
                    intro: 'Mobile warehouse barcode scanning.',
                },
                {
                    route: '/es/gestion-de-almacenes-ez-stockpro/',
                    lang: 'es',
                    family: 'product',
                    title: 'EZ StockPro',
                    intro: 'Escaneo móvil de almacén.',
                },
            ],
        });

        const result = await generateBlogCore(
            {
                keywords: 'mobile warehouse management SAP Business One',
                description: 'Evaluating EZ StockPro handheld workflows',
                wordCount: 1000,
                imageCount: 1,
                target: 'Warehouse managers',
                product: 'EZ StockPro',
                tone: 'professional',
                language: 'both',
            },
            {
                deps: {
                    runPerplexityResearch: async () => ({
                        brief: 'SAP Business One tracks warehouse items; mobile scanning validates lots at receipt.',
                        sources: [
                            {
                                url: 'https://learning.sap.com/courses/managing-logistics-in-sap-business-one',
                                title: 'Managing Logistics in SAP Business One',
                            },
                        ],
                    }),
                    callClaude: async (params) => {
                        const prompt = params.messages[0].content;
                        if (params.system) {
                            return { content: [{ text: astroDraftEn }] };
                        }
                        if (prompt.startsWith('Translate the following HTML blog post')) {
                            return { content: [{ text: astroDraftEs }] };
                        }
                        if (prompt.includes('image generation prompts')) {
                            return { content: [{ text: '["Warehouse operator scanning pallet barcode with rugged handheld"]' }] };
                        }
                        if (prompt.includes('SAME-LANGUAGE ASTRO PAGES')) {
                            interlinkPrompts.push(prompt);
                            if (prompt.includes('/es/recursos/')) {
                                return {
                                    content: [{
                                        text: JSON.stringify([
                                            { anchor: 'escaneo móvil de almacén', url: '/es/gestion-de-almacenes-ez-stockpro/' },
                                            { anchor: 'requisitos para distribuidores de alimentos', url: '/es/recursos/requisitos-erp-distribuidores-alimentos/' },
                                        ]),
                                    }],
                                };
                            }
                            return {
                                content: [{
                                    text: JSON.stringify([
                                        { anchor: 'handheld barcode scanning', url: '/warehouse-management-ez-stockpro/' },
                                        { anchor: 'fooddistributor requirements', url: '/resources/erp-requirements-food-distributors/' },
                                    ]),
                                }],
                            };
                        }
                        throw new Error(`Unexpected Claude prompt in astro test: ${prompt.slice(0, 80)}`);
                    },
                    generateBlogImage: async (prompt) => ({
                        buffer: makePngHeaderBuffer(1280, 720),
                        mimeType: 'image/png',
                        alt: `${prompt} — warehouse`,
                    }),
                    uploadImageToWordPress: async () => {
                        wpUploadCalls++;
                        throw new Error('uploadImageToWordPress must NEVER be called in astro mode');
                    },
                    fetchWordPressPosts: async () => {
                        wpFetchPostsCalls++;
                        throw new Error('fetchWordPressPosts must NEVER be called in astro mode');
                    },
                    fetchAstroLinkCatalog: async () => {
                        astroCatalogCalls++;
                        return mockAstroCatalog;
                    },
                },
            },
        );

        assert.equal(wpUploadCalls, 0, 'Astro mode must skip WordPress media upload');
        assert.equal(wpFetchPostsCalls, 0, 'Astro mode must skip WordPress posts fetch');
        assert.equal(astroCatalogCalls, 1, 'Astro mode must fetch Astro link catalog once');
        assert.equal(result.outputStyle, 'astro');
        assert.equal(result.featuredMediaId, null);

        // EN & ES interlink prompts each received strictly single-language routes
        assert.equal(interlinkPrompts.length, 2);
        assert.doesNotMatch(interlinkPrompts[0], /\/es\//);
        assert.match(interlinkPrompts[1], /\/es\/recursos\//);
        assert.doesNotMatch(interlinkPrompts[1], /"\/warehouse-management-ez-stockpro\/"/);

        // Titles and metadata are extracted and dash-free
        assert.equal(result.title, 'Mobile warehouse management for SAP Business One, receiving and FEFO picking');
        assert.equal(result.spanishTitle, 'Gestión móvil de almacenes para SAP Business One, recepción y picking FEFO');
        assert.doesNotMatch(result.metaDescription, /[\u2013\u2014]| - /);
        assert.doesNotMatch(result.spanishSeo.metaDesc, /[\u2013\u2014]| - /);

        // Both EN and ES HTML bodies are clean semantic HTML: no <h1>, no <div>, no style=, no dashes, no hallucinated celeritech.biz link
        for (const html of [result.htmlContent, result.spanishHtmlContent]) {
            assert.doesNotMatch(html, /<h1\b/i);
            assert.doesNotMatch(html, /<\/?div\b/i);
            assert.doesNotMatch(html, /\sstyle\s*=/i);
            assert.doesNotMatch(html, /<!--/);
            assert.doesNotMatch(html, /invented-hallucinated-url/);
            assert.doesNotMatch(html.replace(/src="[^"]*"/g, '').replace(/href="[^"]*"/g, ''), /[\u2013\u2014\u2015]| - /);
            assert.match(html, /<figure><img src="data:image\/png;base64,[^"]+" alt="[^"]+" width="1280" height="720" loading="lazy" decoding="async" \/><\/figure>/);
        }

        // Verified outbound link kept (without inline style); matching-language internal links spliced (without inline style)
        assert.match(result.htmlContent, /<a href="https:\/\/learning\.sap\.com\/courses\/managing-logistics-in-sap-business-one">SAP Business One logistics<\/a>/);
        assert.match(result.htmlContent, /<a href="\/warehouse-management-ez-stockpro\/">handheld barcode scanning<\/a>/);
        assert.match(result.htmlContent, /<a href="\/resources\/erp-requirements-food-distributors\/">fooddistributor requirements<\/a>/);
        assert.match(result.spanishHtmlContent, /<a href="\/es\/gestion-de-almacenes-ez-stockpro\/">escaneo móvil de almacén<\/a>/);
        assert.match(result.spanishHtmlContent, /<a href="\/es\/recursos\/requisitos-erp-distribuidores-alimentos\/">requisitos para distribuidores de alimentos<\/a>/);

        // Post-check confirms final output is clean and records that raw draft dashes were caught & normalized
        assert.equal(result.postCheck.en.ok, true, JSON.stringify(result.postCheck.en));
        assert.equal(result.postCheck.en.hadRawDashes, true);
        assert.equal(result.postCheck.es.ok, true, JSON.stringify(result.postCheck.es));
        assert.equal(result.postCheck.es.hadRawDashes, true);
    } finally {
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

test('H1 + H2 + M1 + L1 security regressions: parse5 allowlist emitter blocks tag reassembly, nested scheme encoding, custom tags, and end-tag attrs', () => {
    const runFullAstroSanitizePipeline = (rawHtml, allowedUrls = ['https://learning.sap.com/docs']) => {
        let out = sanitizeArticleLinks(rawHtml, { siteUrl: null, allowedUrls });
        out = stripDashesInHtml(sanitizeAstroHtml(out));
        out = stripDashesInHtml(sanitizeAstroHtml(out));
        return out;
    };

    // H1: stripped/unwrapped tag reassembly payloads (single pass and full 2-pass generateBlogCore pipeline)
    const h1Payloads = [
        '<p>a</p><scr<div>ipt>alert(1)</scr<div>ipt>',
        '<p>x<im<a></a>g src=x one<a></a>rror=alert(1)></p>',
        '<p>a</p><scr<<a></a>a></a>ipt>alert(1)</scr<<a></a>a></a>ipt>',
        '<scr<h1>drop</h1>ipt>alert(1)</scr<h1>drop</h1>ipt>',
        '<<script>script>alert(1)</script>',
        '<svg onload="alert(1)"><p><script>alert(1)</script>safe</p></svg>',
        '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;"></table></mtext></math>',
        '<template><script>alert(1)</script><div style="color:red">hidden</div></template><p>ok</p>',
    ];

    for (const payload of h1Payloads) {
        const singlePass = sanitizeAstroHtml(payload);
        const doublePass = sanitizeAstroHtml(singlePass);
        const piped = runFullAstroSanitizePipeline(payload);

        assert.equal(singlePass, doublePass, `Expected sanitizeAstroHtml to be idempotent on: ${payload}`);
        assert.doesNotMatch(singlePass, /<(?:script|img|svg|math|style|template|div|h1)\b/i);
        assert.doesNotMatch(singlePass, /<[^>]+(?:\bon[a-z]+\s*=|\bstyle\s*=)/i);
        assert.doesNotMatch(piped, /<(?:script|img|svg|math|style|template|div|h1)\b/i);
        assert.doesNotMatch(piped, /<[^>]+(?:\bon[a-z]+\s*=|\bstyle\s*=)/i);
        assert.equal(checkAstroContent({ html: singlePass }).ok, true, JSON.stringify(checkAstroContent({ html: singlePass })));
        assert.equal(checkAstroContent({ html: piped }).ok, true, JSON.stringify(checkAstroContent({ html: piped })));
    }

    // H2: &amp;-encoded javascript:, multi-encoded unquoted hrefs, non-ASCII whitespace (\u00A0 \u000B \u000C \u0085),
    // uppercase, entity-encoded schemes, and strict scheme allowlisting (https:, /, #, mailto:).
    const unsafeHrefPayloads = [
        '<p><a href=&amp;#106;avascript:alert(1)>x</a></p>',
        '<p><a href=&amp;amp;#106;avascript:alert(1)>x</a></p>',
        '<p><a href="&amp;amp;amp;#x6A;avascript&amp;colon;alert(1)">x</a></p>',
        '<p><a href="&amp;#0000106&amp;#x61;vascript&amp;#58alert(1)">x</a></p>',
        '<p><a href="\u00A0javascript:alert(1)">x</a></p>',
        '<p><a href="\u000Bjavascript:alert(1)">x</a></p>',
        '<p><a href="\u000Cjavascript:alert(1)">x</a></p>',
        '<p><a href="\u0085javascript:alert(1)">x</a></p>',
        '<p><a href="java\u000B\u000C\u00A0\u0085script:alert(1)">x</a></p>',
        '<p><a href="&nbsp;&#11;&#12;&#133;JAVASCRIPT&COLON;alert(1)">x</a></p>',
        '<p><a href="JAVASCRIPT:alert(1)">x</a></p>',
        '<p><a href="VBSCRIPT:msgbox(1)">x</a></p>',
        '<p><a href="data:text/html,<script>alert(1)</script>">x</a></p>',
        '<p><a href="data:image/png;base64,AAAA">x</a></p>',
        '<p><a href="http://learning.sap.com/insecure">x</a></p>',
        '<p><a href="//evil.example/protocol-relative">x</a></p>',
        '<p><a href="/\\evil.example/backslash-relative">x</a></p>',
    ];

    for (const payload of unsafeHrefPayloads) {
        const rawCheck = checkAstroContent({ html: payload });
        assert.ok(
            rawCheck.flags.some(f => f.code === 'unsafe_html'),
            `Expected checkAstroContent to flag unsafe URL in: ${payload}`,
        );

        const single = sanitizeAstroHtml(payload);
        const piped = runFullAstroSanitizePipeline(payload);
        assert.equal(single, '<p>x</p>', `Expected unsafe <a> to unwrap cleanly for: ${payload}`);
        assert.equal(piped, '<p>x</p>', `Expected full pipeline to unwrap unsafe <a> for: ${payload}`);
        assert.equal(checkAstroContent({ html: single }).ok, true);
    }

    // Unsafe <img src> schemes (including SVG data URI, http:, javascript:) are dropped completely
    const unsafeImgHtml = [
        '<p>',
        '<img src="javascript:alert(1)" alt="bad" />',
        '<img src="&amp;#106;avascript:alert(1)" alt="bad2" />',
        '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+" alt="svg" />',
        '<img src="http://insecure.example/img.png" alt="http" />',
        '<img src="//evil.example/img.png" alt="proto" />',
        'keep</p>',
    ].join('');
    assert.equal(sanitizeAstroHtml(unsafeImgHtml), '<p>keep</p>');

    // Allowed URL schemes (https:, relative /, #, mailto:), uppercase tags/attrs, entity-encoded https:, and full & escaping
    const allowedSchemesHtml = [
        '<P ID="sec-1" STYLE="color:red">',
        '<A HREF="&#104;&#116;&#116;&#112;&#115;&#58;//learning.sap.com/docs?a=1&amp;b=2" REL="noopener">SAP &amp; Docs</A> ',
        '<A HREF="HTTPS://LEARNING.SAP.COM/Guide?x=1&amp;lt=2">Upper HTTPS</A> ',
        '<A HREF="/resources/sap-business-one-vs-netsuite/" TARGET="_blank" REL="noopener">Guide</A> ',
        '<A HREF="#sec-1">Jump</A> ',
        '<A HREF="MAILTO:info@celeritech.biz">Email</A>',
        '</P>',
    ].join('');
    const cleanAllowed = sanitizeAstroHtml(allowedSchemesHtml);
    assert.equal(
        cleanAllowed,
        '<p id="sec-1">' +
            '<a href="https://learning.sap.com/docs?a=1&amp;b=2" rel="noopener">SAP &amp; Docs</a> ' +
            '<a href="HTTPS://LEARNING.SAP.COM/Guide?x=1&amp;lt=2">Upper HTTPS</a> ' +
            '<a href="/resources/sap-business-one-vs-netsuite/">Guide</a> ' +
            '<a href="#sec-1">Jump</a> ' +
            '<a href="MAILTO:info@celeritech.biz">Email</a>' +
            '</p>',
    );
    assert.equal(checkAstroContent({ html: cleanAllowed }).ok, true);
    // escapeHtmlAttr always escapes every '&', never leaving numeric/named entities unescaped
    assert.equal(escapeHtmlAttr('&#106;avascript:alert(1) & "quoted"'), '&amp;#106;avascript:alert(1) &amp; &quot;quoted&quot;');

    // M1: custom, hyphenated, and namespaced tags are flagged by raw checkAstroContent and unwrapped by sanitizeAstroHtml
    const m1Custom = '<p><x-foo onmouseover="alert(1)" style="color:red">hi</x-foo></p>';
    const m1Check = checkAstroContent({ html: m1Custom });
    assert.equal(m1Check.ok, false);
    assert.ok(m1Check.flags.some(f => f.code === 'inline_style'));
    assert.ok(m1Check.flags.some(f => f.code === 'unsafe_html'));
    assert.equal(sanitizeAstroHtml(m1Custom), '<p>hi</p>');
    assert.equal(runFullAstroSanitizePipeline(m1Custom), '<p>hi</p>');

    const m1Namespaced = '<p><o:p onclick="alert(1)" style="color:red">word</o:p><my-widget-2 data-x="1"><strong>ok</strong></my-widget-2></p>';
    assert.equal(sanitizeAstroHtml(m1Namespaced), '<p>word<strong>ok</strong></p>');
    assert.equal(checkAstroContent({ html: sanitizeAstroHtml(m1Namespaced) }).ok, true);

    // L1: end-tag attributes are flagged on raw input and stripped cleanly by the AST emitter
    const l1EndTag = '<p>hi</p style="color:red" onclick="x">';
    const l1RawCheck = checkAstroContent({ html: l1EndTag });
    assert.equal(l1RawCheck.ok, false);
    assert.ok(l1RawCheck.flags.some(f => f.code === 'inline_style'));
    assert.ok(l1RawCheck.flags.some(f => f.code === 'unsafe_html'));
    assert.equal(sanitizeAstroHtml(l1EndTag), '<p>hi</p>');
    assert.equal(checkAstroContent({ html: sanitizeAstroHtml(l1EndTag) }).ok, true);
});

test('M2 entity normalization: numeric, named, and WHATWG cp1252 (0x80-0x9F) dash entities with and without semicolons are normalized across stripper, post-check, and astro buildImageAlt', () => {
    const requiredEntities = [
        { entity: '&#150;', expectedChar: '\u2013' },
        { entity: '&#151;', expectedChar: '\u2014' },
        { entity: '&#x96;', expectedChar: '\u2013' },
        { entity: '&#x97;', expectedChar: '\u2014' },
        { entity: '&#8211;', expectedChar: '\u2013' },
        { entity: '&#8212;', expectedChar: '\u2014' },
        { entity: '&ndash;', expectedChar: '\u2013' },
        { entity: '&mdash;', expectedChar: '\u2014' },
        // Semicolon-less, zero-padded, uppercase, horbar, and Unicode dash glyph variants from review
        { entity: '&#150', expectedChar: '\u2013' },
        { entity: '&#151', expectedChar: '\u2014' },
        { entity: '&#x96', expectedChar: '\u2013' },
        { entity: '&#x97', expectedChar: '\u2014' },
        { entity: '&#8211', expectedChar: '\u2013' },
        { entity: '&#8212', expectedChar: '\u2014' },
        { entity: '&#08212;', expectedChar: '\u2014' },
        { entity: '&#00150', expectedChar: '\u2013' },
        { entity: '&#X97;', expectedChar: '\u2014' },
        { entity: '&ndash', expectedChar: '\u2013' },
        { entity: '&mdash', expectedChar: '\u2014' },
        { entity: '&NDASH;', expectedChar: '\u2013' },
        { entity: '&MDASH', expectedChar: '\u2014' },
        { entity: '&horbar;', expectedChar: '\u2015' },
        { entity: '&horbar', expectedChar: '\u2015' },
        { entity: '\u2E3A', expectedChar: '\u2E3A' },
        { entity: '\u2E3B', expectedChar: '\u2E3B' },
        { entity: '\uFE58', expectedChar: '\uFE58' },
        { entity: '\u2012', expectedChar: '\u2012' },
        { entity: '\u2212', expectedChar: '\u2212' },
        { entity: '\uFF0D', expectedChar: '\uFF0D' },
    ];

    for (const { entity, expectedChar } of requiredEntities) {
        // 1. Direct entity normalization check (including cp1252 0x80-0x9F remap)
        assert.equal(normalizeHtmlEntities(`A ${entity} B`), `A ${expectedChar} B`, `normalizeHtmlEntities failed for ${entity}`);

        // 2. Post-check flags raw entity/glyph in HTML body, metadata, and image alt
        const rawHtml = `<p>Scope ${entity} driver</p>`;
        const bodyCheck = checkAstroContent({ html: rawHtml });
        assert.ok(
            bodyCheck.flags.some(f => f.code === 'dashes'),
            `Expected checkAstroContent body check to flag "${entity}"`,
        );

        const metaCheck = checkAstroContent({ html: '<p>Clean.</p>', metaDescription: `Summary ${entity} detail` });
        assert.ok(
            metaCheck.flags.some(f => f.code === 'dashes'),
            `Expected checkAstroContent meta check to flag "${entity}"`,
        );

        const altCheck = checkAstroContent({ html: `<p><img src="/media/a.webp" alt="Receipt ${entity} scan" width="1280" height="720" /></p>` });
        assert.ok(
            altCheck.flags.some(f => f.code === 'dashes'),
            `Expected checkAstroContent alt check to flag "${entity}"`,
        );

        // 3. stripDashesFromText and stripDashesInHtml eliminate the entity/glyph cleanly
        const strippedText = stripDashesFromText(`Scope ${entity} driver`);
        assert.equal(strippedText, 'Scope, driver', `stripDashesFromText failed for ${entity}`);

        const strippedHtml = stripDashesInHtml(`<p>Scope ${entity} driver</p><img src="/media/a.webp" alt="Lot ${entity} FEFO" width="1280" height="720" />`);
        assert.equal(
            strippedHtml,
            '<p>Scope, driver</p><img src="/media/a.webp" alt="Lot, FEFO" width="1280" height="720" />',
            `stripDashesInHtml failed for ${entity}`,
        );
        assert.equal(checkAstroContent({ html: strippedHtml }).ok, true, `Post-check failed after stripping ${entity}`);

        // 4. buildImageAlt (astro branch only) normalizes cp1252/numeric/named entities with zero C1 control chars or leftover entity text
        const astroAlt = buildImageAlt(
            `Warehouse ${entity} receiving`,
            { url: '/media/a.webp', alt: '' },
            0,
            `SAP ${entity} B1`,
            { outputStyle: 'astro' },
        );
        assert.equal(astroAlt, 'Warehouse, receiving: SAP, B1', `buildImageAlt astro failed for ${entity}`);
        assert.doesNotMatch(astroAlt, /[\u0080-\u009F&]/);
    }

    // WHATWG cp1252 non-dash sanity (e.g. &#128; -> €, &#147;/&#148; -> curly quotes, &#133; -> …)
    assert.equal(normalizeHtmlEntities('&#128;100 &#147;ERP&#148;&#133;'), '€100 “ERP”…');

    // Verify stripDashesInHtml never unescapes &lt;script&gt; back into active HTML tags
    const escapedScriptWithDash = '<p>Escaped &lt;script&gt;alert(1)&lt;/script&gt; &#151; safe &amp; clean</p>';
    const afterStrip = stripDashesInHtml(escapedScriptWithDash);
    assert.equal(afterStrip, '<p>Escaped &lt;script&gt;alert(1)&lt;/script&gt;, safe &amp; clean</p>');
    assert.equal(checkAstroContent({ html: afterStrip }).ok, true);
});

test('L2 + L3 regressions: stripDashesInHtml preserves <code> and <pre> untouched, and fetchAstroLinkCatalog ignores generic GITHUB_* env vars', async () => {
    // L2: <code> and <pre> contents must not have CLI flags, double hyphens, or dashes rewritten
    const htmlWithCode = [
        '<p>Run <code>npm --force</code> — or <code>git log --oneline - 5</code> - before deploying.</p>',
        '<pre><code>curl --retry 3 --max-time 10 -X GET https://api.example.com/v1\n# flag --dry-run — keep verbatim</code></pre>',
    ].join('\n');

    const cleaned = stripDashesInHtml(sanitizeAstroHtml(htmlWithCode));
    assert.match(cleaned, /<code>npm --force<\/code>, or <code>git log --oneline - 5<\/code>, before deploying\./);
    assert.match(cleaned, /<pre><code>curl --retry 3 --max-time 10 -X GET https:\/\/api\.example\.com\/v1\n# flag --dry-run — keep verbatim<\/code><\/pre>/);
    assert.equal(checkAstroContent({ html: cleaned }).ok, true, JSON.stringify(checkAstroContent({ html: cleaned })));

    // L3: fetchAstroLinkCatalog uses only ASTRO_GITHUB_* env vars (or hard-coded defaults), never generic GITHUB_*
    clearAstroCatalogCache();
    const prevEnv = {
        ASTRO_GITHUB_REPO: process.env.ASTRO_GITHUB_REPO,
        ASTRO_GITHUB_REF: process.env.ASTRO_GITHUB_REF,
        ASTRO_GITHUB_TOKEN: process.env.ASTRO_GITHUB_TOKEN,
        GITHUB_REPO: process.env.GITHUB_REPO,
        GITHUB_REF_NAME: process.env.GITHUB_REF_NAME,
        GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    };
    delete process.env.ASTRO_GITHUB_REPO;
    delete process.env.ASTRO_GITHUB_REF;
    delete process.env.ASTRO_GITHUB_TOKEN;
    process.env.GITHUB_REPO = 'wrong-owner/wrong-repo';
    process.env.GITHUB_REF_NAME = 'wrong-branch';
    process.env.GITHUB_TOKEN = 'wrong-generic-token';

    try {
        const seenRequests = [];
        await fetchAstroLinkCatalog({
            forceRefresh: true,
            fetchFn: async (url, init = {}) => {
                seenRequests.push({ url, headers: init.headers || {} });
                return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
            },
        });
        assert.ok(seenRequests.length > 0);
        for (const req of seenRequests) {
            assert.match(req.url, /\/repos\/edorfanini00\/celeritech-website-remake\/contents\//);
            assert.match(req.url, /[?&]ref=main\b/);
            assert.equal(req.headers.Authorization, undefined);
        }
    } finally {
        clearAstroCatalogCache();
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

// ─── WP-Mode Differential Harness Against origin/main (a96572c) ──────────────
function loadMainA96572cReferenceFunctions() {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    let mainServerSrc = null;
    try {
        mainServerSrc = execFileSync('git', ['show', 'a96572c:server/server.js'], {
            cwd: repoRoot,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
    } catch {
        mainServerSrc = null;
    }

    if (mainServerSrc) {
        const normalizedMainSrc = mainServerSrc.replace(/\r\n/g, '\n');
        const extractBlock = (signature, endMarker) => {
            const start = normalizedMainSrc.indexOf(signature);
            assert.notEqual(start, -1, `Could not find "${signature}" in a96572c:server/server.js`);
            const end = normalizedMainSrc.indexOf(endMarker, start);
            assert.notEqual(end, -1, `Could not find end marker "${endMarker}" after "${signature}" in a96572c:server/server.js`);
            return normalizedMainSrc.slice(start, end).trim();
        };

        const injectSrc = extractBlock(
            'function injectImagesIntoBlogHtml(',
            'async function uploadImageToWordPress(',
        );
        const slugifyAndSeoSrc = extractBlock(
            'function slugify(str)',
            'async function fetchWordPressPosts(',
        );
        const linkAnchorSrc = extractBlock(
            'function linkAnchorInParagraphs(html, anchor, url)',
            'async function insertNetworkLinks(',
        );

        // Extract inline buildAlt directly from a96572c's injectImagesIntoBlogHtml body
        const buildAltMatch = injectSrc.match(/const kp = [^\n]+;\s*(?:\/\/[^\n]*\n\s*)*const buildAlt = \([\s\S]*?\n    \};/);
        assert.ok(buildAltMatch, 'Could not extract inline buildAlt from a96572c injectImagesIntoBlogHtml');

        const factory = new Function(
            'silentConsole',
            `
            const console = silentConsole;
            ${injectSrc}
            ${slugifyAndSeoSrc}
            ${linkAnchorSrc}
            function buildAltMain(sectionTitle, image, index, focusKeyphrase = '') {
                ${buildAltMatch[0]}
                return buildAlt(sectionTitle, image, index);
            }
            return { injectImagesIntoBlogHtml, slugify, parseSeoMeta, linkAnchorInParagraphs, buildAltMain };
            `,
        );
        return factory({ log() {}, warn() {}, error() {} });
    }

    // Pinned byte-for-byte fallback snapshot of a96572c if running in a shallow clone without git history
    function slugifyMain(str) {
        return String(str || '')
            .toLowerCase()
            .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
            .replace(/<[^>]+>/g, '')
            .replace(/[^a-z0-9\s-]/g, '')
            .trim()
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 75)
            .replace(/-+$/g, '');
    }
    function buildAltMain(sectionTitle, image, index, focusKeyphrase = '') {
        const kp = (focusKeyphrase || '').replace(/"/g, '').trim();
        const base = (sectionTitle || image.alt || '').replace(/<[^>]+>/g, '').replace(/"/g, '').trim();
        const wantKp = kp && index % 2 === 0;
        if (!wantKp) return base || `Blog image ${index + 1}`;
        if (!base) return index === 0 ? kp : `${kp} — illustration ${index + 1}`;
        return base.toLowerCase().includes(kp.toLowerCase()) ? base : `${base} — ${kp}`;
    }
    function injectImagesMain(htmlContent, uploadedImages, h2Matches, sectionTitles, focusKeyphrase = '') {
        if (!uploadedImages.length) return htmlContent;
        const imgStyle = 'width:100%;height:auto;margin:32px 0 24px;display:block;border-radius:12px;';
        const buildImgTag = (image, sectionTitle, index) =>
            `\n<img src="${image.url}" alt="${buildAltMain(sectionTitle, image, index, focusKeyphrase)}" style="${imgStyle}" />\n`;
        if (h2Matches.length > 0) {
            const insertionPoints = [];
            for (let i = 0; i < Math.min(uploadedImages.length, h2Matches.length); i++) {
                const h2End = h2Matches[i].index + h2Matches[i][0].length;
                insertionPoints.push({ position: h2End, image: uploadedImages[i], sectionTitle: sectionTitles[i], index: i });
            }
            let updatedHtml = htmlContent;
            for (let i = insertionPoints.length - 1; i >= 0; i--) {
                const { position, image, sectionTitle, index } = insertionPoints[i];
                updatedHtml = updatedHtml.slice(0, position) + buildImgTag(image, sectionTitle, index) + updatedHtml.slice(position);
            }
            return updatedHtml;
        }
        const unusedImages = uploadedImages.slice();
        let updatedHtml = htmlContent;
        const h1Match = updatedHtml.match(/<h1[^>]*>[\s\S]*?<\/h1>/i);
        if (h1Match) {
            const insertPos = h1Match.index + h1Match[0].length;
            const imgTags = unusedImages.map((image, index) => buildImgTag(image, sectionTitles[index], index)).join('');
            return updatedHtml.slice(0, insertPos) + imgTags + updatedHtml.slice(insertPos);
        }
        const divMatch = updatedHtml.match(/<div[^>]*>/i);
        if (divMatch) {
            const insertPos = divMatch.index + divMatch[0].length;
            const imgTags = unusedImages.map((image, index) => buildImgTag(image, sectionTitles[index], index)).join('');
            return updatedHtml.slice(0, insertPos) + imgTags + updatedHtml.slice(insertPos);
        }
        const imgTags = unusedImages.map((image, index) => buildImgTag(image, sectionTitles[index], index)).join('');
        return updatedHtml + imgTags;
    }
    function parseSeoMetaMain(content, fallbackKeyphrase = '') {
        let seoTitle = content.match(/<!--\s*SEO_TITLE:\s*(.+?)\s*-->/)?.[1] || '';
        let metaDesc = content.match(/<!--\s*META_DESC:\s*(.+?)\s*-->/)?.[1] || '';
        const seoKeywords = content.match(/<!--\s*SEO_KEYWORDS:\s*(.+?)\s*-->/)?.[1]?.split(',').map(k => k.trim()).filter(Boolean) || [];
        const focusKeyphrase = (content.match(/<!--\s*FOCUS_KEYPHRASE:\s*(.+?)\s*-->/)?.[1] || seoKeywords[0] || fallbackKeyphrase || '').trim();
        const rawSlug = content.match(/<!--\s*SLUG:\s*(.+?)\s*-->/)?.[1] || '';
        const slug = slugifyMain(rawSlug || focusKeyphrase);
        if (seoTitle.length > 60) {
            seoTitle = seoTitle.slice(0, 60);
            const lastSpace = seoTitle.lastIndexOf(' ');
            if (lastSpace > 40) seoTitle = seoTitle.slice(0, lastSpace);
            seoTitle = seoTitle.replace(/[\s,;:.\-—|]+$/, '');
        }
        if (metaDesc.length > 155) {
            metaDesc = metaDesc.slice(0, 155);
            const lastSpace = metaDesc.lastIndexOf(' ');
            if (lastSpace > 120) metaDesc = metaDesc.slice(0, lastSpace);
            metaDesc = metaDesc.replace(/[\s,;:.\-]+$/, '');
        }
        return { seoTitle, metaDesc, seoKeywords, focusKeyphrase, slug };
    }
    function linkAnchorMain(html, anchor, url) {
        let done = false;
        const out = html.replace(/<p\b[^>]*>[\s\S]*?<\/p>/gi, (para) => {
            if (done) return para;
            const idx = para.toLowerCase().indexOf(anchor.toLowerCase());
            if (idx === -1) return para;
            const before = para.slice(0, idx);
            if (before.lastIndexOf('<') > before.lastIndexOf('>')) return para;
            if ((before.match(/<a\b/gi) || []).length > (before.match(/<\/a>/gi) || []).length) return para;
            done = true;
            const original = para.slice(idx, idx + anchor.length);
            return `${before}<a href="${url}" style="color:#FF8300;text-decoration:underline;font-weight:600;">${original}</a>${para.slice(idx + anchor.length)}`;
        });
        return done ? out : null;
    }
    return {
        injectImagesIntoBlogHtml: injectImagesMain,
        slugify: slugifyMain,
        parseSeoMeta: parseSeoMetaMain,
        linkAnchorInParagraphs: linkAnchorMain,
        buildAltMain,
    };
}

test('WP-mode differential harness: injectImagesIntoBlogHtml, parseSeoMeta, linkAnchorInParagraphs, slugify, and WP buildImageAlt are byte-identical to origin/main a96572c across 5,000 seeded inputs', () => {
    const ref = loadMainA96572cReferenceFunctions();

    // Deterministic Mulberry32 PRNG (fixed seed corpus)
    let state = 0x20261207 >>> 0;
    const rand = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const randInt = (min, max) => min + Math.floor(rand() * (max - min + 1));

    const atoms = [
        'SAP Business One', 'ERP adoption', 'lot tracking', 'warehouse', 'FEFO picking',
        ' — ', ' – ', ' - ', '--', '&mdash;', '&ndash;', '&#150;', '&#151;', '&#x96;', '&#x97;', '&#8212',
        '&amp;', '&', '"quoted"', "'single'", '<strong>bold</strong>', '<em>énfasis</em>',
        'adopción de ERP', 'gestión móvil', '15–30 users', 'Orders > 500', 'AT&T', '',
    ];
    const makePhrase = (minParts = 1, maxParts = 6) => {
        const n = randInt(minParts, maxParts);
        const out = [];
        for (let i = 0; i < n; i++) out.push(pick(atoms));
        return out.join(' ');
    };

    const origConsoleLog = console.log;
    console.log = () => {};
    let astroSanityDiffs = 0;

    try {
        const CORPUS_SIZE = 1000;
        for (let i = 0; i < CORPUS_SIZE; i++) {
            // 1. slugify
            const slugInput = makePhrase(1, 8);
            assert.equal(slugify(slugInput), ref.slugify(slugInput), `slugify mismatch at seed index ${i}`);

            // 2. buildImageAlt (WP default & explicit 'wordpress') vs a96572c inline buildAlt
            const secTitle = rand() < 0.2 ? '' : makePhrase(1, 4);
            const imgObj = {
                url: `https://celeritech.biz/wp-content/uploads/2026/12/img-${i}.jpg`,
                alt: rand() < 0.25 ? '' : makePhrase(1, 4),
            };
            const altIdx = randInt(0, 4);
            const kp = rand() < 0.2 ? '' : makePhrase(1, 3);
            const expectedAlt = ref.buildAltMain(secTitle, imgObj, altIdx, kp);
            assert.equal(buildImageAlt(secTitle, imgObj, altIdx, kp), expectedAlt, `buildImageAlt default mismatch at ${i}`);
            assert.equal(
                buildImageAlt(secTitle, imgObj, altIdx, kp, { outputStyle: 'wordpress' }),
                expectedAlt,
                `buildImageAlt wordpress mismatch at ${i}`,
            );
            if (buildImageAlt(secTitle, imgObj, altIdx, kp, { outputStyle: 'astro' }) !== expectedAlt) {
                astroSanityDiffs++;
            }

            // 3. parseSeoMeta
            const includeTitle = rand() < 0.85;
            const includeDesc = rand() < 0.85;
            const includeKw = rand() < 0.8;
            const includeKp = rand() < 0.75;
            const includeSlug = rand() < 0.6;
            const seoHtml = [
                includeKp ? `<!-- FOCUS_KEYPHRASE: ${makePhrase(1, 3)} -->` : '',
                includeTitle ? `<!-- SEO_TITLE: ${makePhrase(2, 10)} -->` : '',
                includeDesc ? `<!-- META_DESC: ${makePhrase(3, 18)} -->` : '',
                includeSlug ? `<!-- SLUG: ${makePhrase(1, 4)} -->` : '',
                includeKw ? `<!-- SEO_KEYWORDS: ${makePhrase(1, 2)}, ${makePhrase(1, 2)}, ${makePhrase(1, 2)} -->` : '',
                `<p>${makePhrase(2, 6)}</p>`,
            ].filter(Boolean).join('\n');
            const fallbackKp = makePhrase(1, 2);
            const expectedSeo = ref.parseSeoMeta(seoHtml, fallbackKp);
            assert.deepEqual(parseSeoMeta(seoHtml, fallbackKp), expectedSeo, `parseSeoMeta default mismatch at ${i}`);
            assert.deepEqual(
                parseSeoMeta(seoHtml, fallbackKp, { outputStyle: 'wordpress' }),
                expectedSeo,
                `parseSeoMeta wordpress mismatch at ${i}`,
            );
            if (JSON.stringify(parseSeoMeta(seoHtml, fallbackKp, { outputStyle: 'astro' })) !== JSON.stringify(expectedSeo)) {
                astroSanityDiffs++;
            }

            // 4. injectImagesIntoBlogHtml (covers H2s, H1-only, div-only, p-only, and bare prose)
            const layout = pick(['h2', 'h1-only', 'div-only', 'p-only', 'bare']);
            let bodyHtml = '';
            if (layout === 'h2') {
                const h2Count = randInt(1, 3);
                const parts = ['<div style="max-width:780px;">', `<h1>${makePhrase(1, 3)}</h1>`, `<p>${makePhrase(2, 4)}</p>`];
                for (let h = 0; h < h2Count; h++) {
                    parts.push(`<h2 style="color:#FF8300;">${makePhrase(1, 3)}</h2>`, `<p>${makePhrase(2, 5)}</p>`);
                }
                parts.push('</div>');
                bodyHtml = parts.join('\n');
            } else if (layout === 'h1-only') {
                bodyHtml = `<h1>${makePhrase(1, 3)}</h1>\n<p>${makePhrase(2, 5)}</p>`;
            } else if (layout === 'div-only') {
                bodyHtml = `<div class="wrap"><p>${makePhrase(2, 5)}</p></div>`;
            } else if (layout === 'p-only') {
                bodyHtml = `<p>${makePhrase(2, 5)}</p>\n<p>${makePhrase(2, 5)}</p>`;
            } else {
                bodyHtml = makePhrase(2, 5);
            }
            const imgCount = randInt(0, 3);
            const imgs = Array.from({ length: imgCount }, (_, k) => ({
                url: `https://celeritech.biz/wp-content/uploads/2026/12/pic-${i}-${k}.jpg`,
                alt: makePhrase(1, 3),
            }));
            const h2Matches = [...bodyHtml.matchAll(/<h2[^>]*>(.*?)<\/h2>/gi)];
            const secTitles = h2Matches.map(m => m[1].replace(/<[^>]+>/g, '').trim());
            const expectedInjected = ref.injectImagesIntoBlogHtml(bodyHtml, imgs, h2Matches, secTitles, kp);
            assert.equal(
                injectImagesIntoBlogHtml(bodyHtml, imgs, h2Matches, secTitles, kp),
                expectedInjected,
                `injectImagesIntoBlogHtml default mismatch at ${i}`,
            );
            assert.equal(
                injectImagesIntoBlogHtml(bodyHtml, imgs, h2Matches, secTitles, kp, { outputStyle: 'wordpress' }),
                expectedInjected,
                `injectImagesIntoBlogHtml wordpress mismatch at ${i}`,
            );
            if (injectImagesIntoBlogHtml(bodyHtml, imgs, h2Matches, secTitles, kp, { outputStyle: 'astro' }) !== expectedInjected) {
                astroSanityDiffs++;
            }

            // 5. linkAnchorInParagraphs
            const anchorTarget = pick(['SAP Business One', 'ERP adoption', 'lot tracking', 'FEFO picking', 'adopción de ERP']);
            const paraHtml = [
                `<h2>${anchorTarget} heading</h2>`,
                `<p title="${anchorTarget}">First <a href="https://existing.example/">${anchorTarget}</a> and then ${makePhrase(2, 5)} ${anchorTarget} in prose.</p>`,
                `<p>Second ${anchorTarget} paragraph.</p>`,
            ].join('\n');
            const targetUrl = 'https://celeritech.biz/blog/target-post/';
            const expectedLinked = ref.linkAnchorInParagraphs(paraHtml, anchorTarget, targetUrl);
            assert.equal(
                linkAnchorInParagraphs(paraHtml, anchorTarget, targetUrl),
                expectedLinked,
                `linkAnchorInParagraphs default mismatch at ${i}`,
            );
            assert.equal(
                linkAnchorInParagraphs(paraHtml, anchorTarget, targetUrl, { outputStyle: 'wordpress' }),
                expectedLinked,
                `linkAnchorInParagraphs wordpress mismatch at ${i}`,
            );
            if (linkAnchorInParagraphs(paraHtml, anchorTarget, targetUrl, { outputStyle: 'astro' }) !== expectedLinked) {
                astroSanityDiffs++;
            }
        }
    } finally {
        console.log = origConsoleLog;
    }

    // Sanity check: forcing astro mode on the same seeded corpus must produce substantial differences,
    // proving the differential harness genuinely detects behavioural divergence.
    assert.ok(astroSanityDiffs > 500, `Expected astro sanity check to diverge, got only ${astroSanityDiffs} diffs`);
});
