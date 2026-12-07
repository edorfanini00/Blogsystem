import test from 'node:test';
import assert from 'node:assert/strict';

// Prevent server.js from binding TCP port 3001 when imported in unit tests.
process.env.BLOG_STUDIO_NO_LISTEN = '1';

import {
    resolveOutputStyle,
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
