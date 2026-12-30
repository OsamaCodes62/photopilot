#!/usr/bin/env node
// Publishes the template shelf to a private Cloud Storage bucket (plan/19).
//
//   node -r sucrase/register scripts/publish-templates.js --env testing --dry-run
//   node -r sucrase/register scripts/publish-templates.js --env testing
//   node -r sucrase/register scripts/publish-templates.js --env production
//   ... --out /tmp/shelf     write what would be uploaded to a folder and stop
//
// It reads the full seed (every bundled template and variant, in its category) from
// src/domain/styleCatalog.ts and the pictures from the template source folder,
// refuses to publish anything the app would not accept, uploads each picture
// under a name that includes its hash (so a changed picture is a new object
// and nothing is ever purged), and uploads catalog.json LAST, so a phone never
// sees a catalogue that points at a picture that is not there yet.
//
// Runs as the logged-in `gcloud` account. No credentials are stored anywhere.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const { SEED_CATEGORIES } = require(path.join(root, 'src/domain/styleCatalog.ts'));
const { parseManifest, MANIFEST_SCHEMA_VERSION } = require(path.join(root, 'src/domain/catalogManifest.ts'));
const { capabilitiesUsedBy } = require(path.join(root, 'src/domain/templateInputs.ts'));
const { validateSpec, composeText } = require(path.join(root, 'src/domain/templates.ts'));

const ENVS = {
  testing: { project: 'photopilot-testing', bucket: 'photopilot-templates-testing' },
  production: { project: 'photopilot-production', bucket: 'photopilot-templates-production' },
};
const IMMUTABLE = 'public, max-age=31536000, immutable';
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function parseArgs(argv) {
  const args = { env: null, dryRun: false, out: null, src: null, bucket: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--env') args.env = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--src') args.src = argv[++i];
    else if (a === '--bucket') args.bucket = argv[++i];
    else fail(`unknown argument ${a}`);
  }
  return args;
}

function fail(message) {
  console.error(`publish-templates: ${message}`);
  process.exit(1);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Every style and variant on the shelf, with its parent for variants. */
function shelfStyles() {
  const all = [];
  for (const c of SEED_CATEGORIES.filter((c) => !c.hiddenOnHome)) {
    for (const s of c.styles) {
      all.push({ style: s, parent: null, category: c.id });
      for (const v of s.variants ?? []) all.push({ style: v, parent: s, category: c.id });
    }
  }
  return all;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = args.env ? ENVS[args.env] : null;
  if (!args.out && !target) fail('give --env testing|production (or --out DIR to just write the files)');
  if (args.env && !target) fail(`unknown env "${args.env}"`);
  const bucket = args.bucket ?? target?.bucket;

  const src = path.resolve(root, args.src ?? (fs.existsSync(path.join(root, 'template-source')) ? 'template-source' : 'assets/templates'));
  if (!fs.existsSync(src)) fail(`picture folder not found: ${src}`);

  const entries = shelfStyles();
  const ids = new Set(entries.map((e) => e.style.id));
  const files = new Map(); // object path -> local file

  const assetFor = (file) => {
    if (!fs.existsSync(file)) return null;
    const hash = sha256(file);
    const name = path.basename(file);
    const objectPath = `assets/${hash.slice(0, 16)}/${name}`;
    files.set(objectPath, file);
    return { path: objectPath, sha256: hash.slice(0, 32) };
  };

  const problems = [];
  const stylesByCategory = new Map();
  const manifestStyle = (style) => {
    const reference = assetFor(path.join(src, `${style.id}.jpg`));
    if (!reference) {
      problems.push(`${style.id}: no reference picture at ${path.join(src, `${style.id}.jpg`)}`);
      return null;
    }
    const card = assetFor(path.join(src, 'cards', `${style.id}.webp`));
    // `<id>-2.jpg`, `<id>-3.jpg`, ... are illustration pages — unless that name
    // is itself another template's reference (a variant such as rooftop-banner-2).
    const examples = [];
    for (let n = 2; n < 10; n++) {
      const name = `${style.id}-${n}`;
      if (ids.has(name)) continue;
      const example = assetFor(path.join(src, `${name}.jpg`));
      if (example) examples.push(example);
    }
    const { beforeUri, afterUri, heroUri, exampleUris, variants, template, ...rest } = style;
    const out = { ...rest, assets: { reference, ...(card ? { card } : {}), ...(examples.length ? { examples } : {}) } };
    if (template) {
      out.template = template;
      out.requires = capabilitiesUsedBy(template, composeText);
      for (const p of validateSpec(template, out.requires)) problems.push(`${style.id}: ${p}`);
    }
    return out;
  };

  for (const { style, parent, category } of entries) {
    if (parent) continue; // variants are nested under their parent below
    const built = manifestStyle(style);
    if (!built) continue;
    const kids = (style.variants ?? []).map(manifestStyle).filter(Boolean);
    if (kids.length) built.variants = kids;
    stylesByCategory.set(category, [...(stylesByCategory.get(category) ?? []), built]);
  }
  const styles = [...stylesByCategory.values()].flat();
  if (problems.length) {
    console.error('Not publishing — fix these first:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  const now = new Date();
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    catalogueId: `release-${now.toISOString().replace(/\D/g, '').slice(0, 14)}`,
    generatedAt: now.toISOString(),
    categories: SEED_CATEGORIES.filter((c) => stylesByCategory.has(c.id)).map((c) => ({
      id: c.id,
      name: c.name,
      layout: c.layout,
      styles: stylesByCategory.get(c.id),
    })),
  };
  // What the app will do with it: nothing dropped, or we do not publish.
  const roundTrip = parseManifest(JSON.parse(JSON.stringify(manifest)));
  const count = (list) => list.reduce((n, s) => n + 1 + (s.variants?.length ?? 0), 0);
  if (!roundTrip || count(roundTrip.categories.flatMap((c) => c.styles)) !== count(styles)) {
    fail('the app would drop some of these templates (its own checks reject them); run the app tests to see which');
  }

  const stage = args.out ? path.resolve(args.out) : fs.mkdtempSync(path.join(os.tmpdir(), 'photopilot-shelf-'));
  fs.mkdirSync(stage, { recursive: true });
  for (const [objectPath, file] of files) {
    fs.mkdirSync(path.dirname(path.join(stage, objectPath)), { recursive: true });
    fs.copyFileSync(file, path.join(stage, objectPath));
  }
  const catalogFile = path.join(stage, 'catalog.json');
  fs.writeFileSync(catalogFile, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`${count(styles)} templates, ${files.size} pictures, catalogue ${manifest.catalogueId}`);
  console.log(`staged in ${stage}`);
  if (args.out) return;

  // What is live now, to say what would change.
  const gcloud = (list, options = {}) => spawnSync('gcloud', list, { encoding: 'utf8', ...options });
  const live = gcloud(['storage', 'cat', `gs://${bucket}/catalog.json`, '--project', target.project]);
  let liveIds = [];
  if (live.status === 0) {
    try {
      const liveManifest = JSON.parse(live.stdout);
      const liveStyles = liveManifest.categories ? liveManifest.categories.flatMap((c) => c.styles) : liveManifest.styles;
      liveIds = liveStyles.flatMap((s) => [s.id, ...(s.variants ?? []).map((v) => v.id)]);
    } catch {
      /* first publish, or unreadable */
    }
  }
  const newIds = styles.flatMap((s) => [s.id, ...(s.variants ?? []).map((v) => v.id)]);
  console.log(
    `live: ${liveIds.length ? `${liveIds.length} templates` : 'nothing yet'}; ` +
      `added ${newIds.filter((i) => !liveIds.includes(i)).length}, removed ${liveIds.filter((i) => !newIds.includes(i)).length}`
  );
  if (args.dryRun) {
    console.log(`dry run: nothing uploaded (would write to gs://${bucket})`);
    return;
  }

  // Pictures first (never overwriting: a hashed name is its own content), the
  // catalogue last.
  for (const objectPath of files.keys()) {
    const ext = path.extname(objectPath).toLowerCase();
    const result = gcloud(
      [
        'storage', 'cp', '--no-clobber', path.join(stage, objectPath), `gs://${bucket}/${objectPath}`,
        '--project', target.project, `--cache-control=${IMMUTABLE}`, `--content-type=${IMAGE_TYPES[ext] ?? 'application/octet-stream'}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    if (result.status !== 0) fail(`upload failed for ${objectPath}\n${result.stderr}`);
    process.stdout.write('.');
  }
  process.stdout.write('\n');
  const done = gcloud(
    ['storage', 'cp', catalogFile, `gs://${bucket}/catalog.json`, '--project', target.project, '--cache-control=no-cache', '--content-type=application/json'],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  if (done.status !== 0) fail(`catalogue upload failed\n${done.stderr}`);
  console.log(`published ${manifest.catalogueId} to gs://${bucket}`);
}

main();
