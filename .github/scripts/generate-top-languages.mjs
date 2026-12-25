import fs from 'node:fs/promises';
import path from 'node:path';

const USERNAME = process.env.GITHUB_USERNAME || 'msmrexe';
const TOKEN = process.env.STATS_TOKEN || process.env.GITHUB_TOKEN;
const OUTPUT_PATH = process.env.OUTPUT_PATH || path.join('assets', 'stats', 'top-languages.svg');
const LANGS_COUNT = 8;
const HIDDEN_LANGS = new Set(['jupyter notebook']);

if (!TOKEN) {
  console.error('Missing STATS_TOKEN (or GITHUB_TOKEN) environment variable.');
  process.exit(1);
}

const QUERY = `
  query($login: String!, $after: String) {
    user(login: $login) {
      repositories(
        first: 100
        after: $after
        isFork: false
        ownerAffiliations: [OWNER, ORGANIZATION_MEMBER, COLLABORATOR]
      ) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          nameWithOwner
          languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
            edges {
              size
              node {
                name
                color
              }
            }
          }
        }
      }
    }
  }
`;

async function fetchAllRepositories() {
  const repos = [];
  let after = null;

  while (true) {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
        'User-Agent': 'msmrexe-top-languages-script',
      },
      body: JSON.stringify({
        query: QUERY,
        variables: { login: USERNAME, after },
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub GraphQL error ${res.status}: ${text}`);
    }

    const json = await res.json();
    if (json.errors?.length) {
      throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
    }

    const repoConn = json.data?.user?.repositories;
    if (!repoConn) {
      throw new Error(`No repositories found for user "${USERNAME}".`);
    }

    repos.push(...(repoConn.nodes || []));

    if (!repoConn.pageInfo?.hasNextPage) break;
    after = repoConn.pageInfo.endCursor;
  }

  return repos;
}

function escapeXml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildSvg(langs) {
  const barWidth = 290;
  const totalBytes = langs.reduce((sum, l) => sum + l.size, 0);

  let x = 0;
  const barRects = langs
    .map((lang, idx) => {
      const w =
        idx === langs.length - 1
          ? Math.max(0, barWidth - x)
          : (lang.size / totalBytes) * barWidth;
      const rect = `        <rect
          mask="url(#rect-mask)"
          data-testid="lang-progress"
          x="${x.toFixed(2)}"
          y="0"
          width="${w.toFixed(2)}"
          height="8"
          fill="${escapeXml(lang.color)}"
        />`;
      x += w;
      return rect;
    })
    .join('\n');

  const half = Math.ceil(langs.length / 2);
  const leftCol = langs.slice(0, half);
  const rightCol = langs.slice(half);

  const renderCol = (items, delayStart) =>
    items
      .map((lang, i) => {
        const y = i * 25;
        const pct = ((lang.size / totalBytes) * 100).toFixed(2);
        const delay = delayStart + i * 150;
        return `<g transform="translate(0, ${y})">
    <g class="stagger" style="animation-delay: ${delay}ms">
      <circle cx="5" cy="6" r="5" fill="${escapeXml(lang.color)}" />
      <text data-testid="lang-name" x="15" y="10" class="lang-name">${escapeXml(lang.name)} ${pct}%</text>
    </g>
  </g>`;
      })
      .join('');

  return `<svg
  width="340"
  height="190"
  viewBox="0 0 340 190"
  fill="none"
  xmlns="http://www.w3.org/2000/svg"
  role="img"
  aria-labelledby="titleId descId"
>
  <title id="titleId">Most Used Languages</title>
  <desc id="descId">Top languages across all repositories and organizations for ${escapeXml(USERNAME)}</desc>
  <style>
    .header {
      font: 600 18px 'Segoe UI', Ubuntu, "Helvetica Neue", Sans-Serif;
      fill: #fe428e;
      animation: fadeInAnimation 0.8s ease-in-out forwards;
    }
    @supports(-moz-appearance: auto) {
      .header { font-size: 15.5px; }
    }
    .lang-name {
      font: 400 11px 'Segoe UI', Ubuntu, Sans-Serif;
      fill: #a9fef7;
    }
    .stagger {
      opacity: 0;
      animation: fadeInAnimation 0.3s ease-in-out forwards;
    }
    #rect-mask rect {
      animation: slideInAnimation 1s ease-in-out forwards;
    }
    @keyframes slideInAnimation {
      from { width: 0; }
      to { width: ${barWidth}px; }
    }
    @keyframes fadeInAnimation {
      from { opacity: 0; }
      to { opacity: 1; }
    }
  </style>

  <rect
    data-testid="card-bg"
    x="0.5"
    y="0.5"
    rx="5.0"
    height="99%"
    stroke="#e4e2e2"
    width="339"
    fill="#141321"
    stroke-opacity="0.0"
  />

  <g data-testid="card-title" transform="translate(25, 35)">
    <text x="0" y="0" class="header" data-testid="header">Most Used Languages</text>
  </g>

  <g data-testid="main-card-body" transform="translate(0, 55)">
    <svg data-testid="lang-items" x="25">
      <mask id="rect-mask">
        <rect x="0" y="0" width="${barWidth}" height="8" fill="white" rx="5" />
      </mask>
${barRects}

      <g transform="translate(0, 25)">
        <g transform="translate(0, 0)">${renderCol(leftCol, 450)}</g>
        <g transform="translate(150, 0)">${renderCol(rightCol, 450 + half * 150)}</g>
      </g>
    </svg>
  </g>
</svg>
`;
}

async function main() {
  const repos = await fetchAllRepositories();
  const totals = new Map();

  for (const repo of repos) {
    if (!repo?.languages?.edges) continue;
    for (const edge of repo.languages.edges) {
      const name = edge?.node?.name;
      const size = edge?.size || 0;
      if (!name || size <= 0) continue;
      if (HIDDEN_LANGS.has(name.toLowerCase())) continue;

      const prev = totals.get(name);
      totals.set(name, {
        name,
        size: (prev?.size || 0) + size,
        color: edge.node.color || prev?.color || '#858585',
      });
    }
  }

  const topLangs = [...totals.values()]
    .sort((a, b) => b.size - a.size)
    .slice(0, LANGS_COUNT);

  if (topLangs.length === 0) {
    throw new Error('No language data returned from GitHub API.');
  }

  const svg = buildSvg(topLangs);
  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, svg, 'utf8');

  console.log(
    `Scanned ${repos.length} repositories. Wrote ${OUTPUT_PATH} with: ${topLangs
      .map((l) => l.name)
      .join(', ')}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
