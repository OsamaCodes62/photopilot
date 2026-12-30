// mobile/src/imaging/decodeBench.ts
//
// The cold-vs-warm first-draw benchmark. Development builds only; nothing
// imports this unless EXPO_PUBLIC_DECODE_BENCH is set.
//
// It exists because the decoded-image cache was built on an assumption that
// turned out to be wrong. `loadSkiaImage` calls `Skia.Image
// .MakeImageFromEncoded`, which is `SkImages::DeferredFromEncodedData`
// (JsiSkImageFactory.h:29) — the library's own doc says it "attempts to defer
// decoding until the image is actually used/drawn". So the LRU caches an
// UNDECODED handle. A synchronous cache hit in JS proves the handle was
// there; it proves nothing about the 200-270ms decode, which happens later,
// at draw time, wherever Skia decides to do it. Revisit speed was coming from
// Skia's own decoded/texture cache, not ours.
//
// Three things have to be measured before any warming mechanism is built on
// top of that:
//
//  1. What the first draw of a fresh handle actually costs, per tier.
//  2. Whether a warming primitive removes that cost from the first draw —
//     and WHICH primitive. Two candidates, and they are not equivalent:
//       - readPixels(1x1) forces a decode, but a FULL-SIZE one: it asks for
//         the image's own pixels, so the codec cannot use a scaled decode.
//       - an offscreen draw at the destination size asks for exactly what
//         the screen asks for, so whatever Skia would do for the real draw —
//         including a scaled decode — is what gets warmed.
//     If JPEG scaled decode is in play (libjpeg can emit 1/2, 1/4, 1/8
//     directly), readPixels is doing strictly more work than the draw needs,
//     and warming with it would be worse than not warming at all.
//  3. What a decoded image of each tier costs in memory.
//
// `makeNonTextureImage()` is NOT a candidate: its own doc says it "returns
// original SkImage ... if encoded in a stream", i.e. it hands a lazy image
// straight back without decoding.
import { AlphaType, ColorType, Skia } from '@shopify/react-native-skia';
import type { SkImage } from '@shopify/react-native-skia';
import { Directory, File, Paths } from 'expo-file-system';
import { generateCard, generateStage } from '../persistence/thumbnails';
import { readIndex } from '../persistence/projectIndex';
import { readProjectDocument, resolveProjectPath } from '../persistence/projectFiles';
import { originalVersion } from '../domain/selectors';

/** The stage box on an iPhone 17: ~373x560pt at 3x. The destination size is
 *  load-bearing — a draw into a small box may decode at a reduced scale, and
 *  measuring against the wrong box would hide that. */
const DEST_W = 1120;
const DEST_H = 1680;

/** Every timing is the MEDIAN of this many runs, each on a brand-new handle.
 *  A single sample is dominated by whatever the GC was doing. */
const RUNS = 4;

type Warm = 'none' | 'readPixels' | 'offscreenDraw';

export interface BenchRow {
  tier: string;
  warm: Warm;
  pixels: string;
  /** Skia.Data.fromURI — the file read, not the decode. */
  readMs: number;
  /** MakeImageFromEncoded. Expected to be ~0: header parse only. */
  handleMs: number;
  /** The warming primitive itself. 0 for the control. */
  warmMs: number;
  /** First draw of the handle AFTER warming. This is the number that
   *  matters: it is the stall the user sees on a rail tap. */
  firstDrawMs: number;
  /** Second draw of the same handle. The floor — pure raster, no decode. */
  secondDrawMs: number;
  decodedMB: number;
}

/** Results go to a FILE, not just the console. Metro's output belongs to
 *  whoever started the dev server, and a benchmark whose findings you can
 *  only read by looking over someone's shoulder is not a measurement you can
 *  act on. Every phase is timestamped so the host-side RSS samples
 *  (scripts/bench-memory.sh) can be lined up against the window where N
 *  decoded images were actually alive. */
const BENCH_DIR = 'photopilot-bench';

function benchFile(name: string): File {
  const dir = new Directory(Paths.document, BENCH_DIR);
  if (!dir.exists) dir.create();
  return new File(dir, name);
}

let log: File | null = null;
const lines: string[] = [];

/** Rewrites the whole file each time rather than appending. The log is a few
 *  dozen lines, and a partial write here would cost more to debug than the
 *  rewrite costs to run. */
function say(line: string): void {
  console.log(`[BENCH] ${line}`);
  lines.push(`${new Date().toISOString()}  ${line}`);
  log?.write(lines.join('\n'));
}

const now = (): number =>
  typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const round = (n: number): number => Math.round(n * 10) / 10;

/** One draw of `img` into a fresh offscreen surface at the destination size,
 *  fit-contained the way the stage does it. A CPU surface, so drawImageRect
 *  rasterizes synchronously and the elapsed time is the real cost — with the
 *  caveat that the on-screen canvas is GPU-backed and additionally uploads a
 *  texture. This measures the decode, which is the part that costs 200ms+;
 *  it does not measure the upload. */
function drawOnce(img: SkImage): void {
  const surface = Skia.Surface.MakeOffscreen(DEST_W, DEST_H);
  if (!surface) throw new Error('MakeOffscreen failed');
  const canvas = surface.getCanvas();
  const scale = Math.min(DEST_W / img.width(), DEST_H / img.height());
  const w = img.width() * scale;
  const h = img.height() * scale;
  canvas.drawImageRect(
    img,
    Skia.XYWHRect(0, 0, img.width(), img.height()),
    Skia.XYWHRect((DEST_W - w) / 2, (DEST_H - h) / 2, w, h),
    Skia.Paint(),
  );
  surface.flush();
  surface.dispose();
}

/** Forces a full-size decode and throws the pixels away. One pixel is read
 *  back so the 49MB buffer never crosses into JS — the decode is the point,
 *  not the copy. */
function forceDecode(img: SkImage): void {
  img.readPixels(0, 0, {
    width: 1,
    height: 1,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Premul,
  });
}

async function sample(uri: string, warm: Warm): Promise<Omit<BenchRow, 'tier' | 'warm'>> {
  const reads: number[] = [];
  const handles: number[] = [];
  const warms: number[] = [];
  const firsts: number[] = [];
  const seconds: number[] = [];
  let pixels = '?';
  let decodedMB = 0;

  for (let i = 0; i < RUNS; i += 1) {
    // A FRESH handle every run. Skia keys its decode cache on the image's
    // unique id, so reusing one would measure the cache, not the decode.
    const t0 = now();
    const data = await Skia.Data.fromURI(uri);
    const t1 = now();
    const img = Skia.Image.MakeImageFromEncoded(data);
    const t2 = now();
    if (!img) throw new Error(`decode failed: ${uri}`);

    const w0 = now();
    if (warm === 'readPixels') forceDecode(img);
    else if (warm === 'offscreenDraw') drawOnce(img);
    const w1 = now();

    drawOnce(img);
    const d1 = now();
    drawOnce(img);
    const d2 = now();

    pixels = `${img.width()}x${img.height()}`;
    decodedMB = (img.width() * img.height() * 4) / (1024 * 1024);
    img.dispose();

    // Yield between runs. Back-to-back full-resolution texture uploads with
    // no gap trip a debug assert inside GrResourceCache (seen: SIGTRAP in
    // refAndMakeResourceMRU under LockTextureProxyView for a 4032x3024 lazy
    // image). Giving the GPU queue a frame to drain measures the same thing
    // without benchmarking Skia's debug assertions.
    await new Promise((r) => setTimeout(r, 120));

    reads.push(t1 - t0);
    handles.push(t2 - t1);
    warms.push(w1 - w0);
    firsts.push(d1 - w1);
    seconds.push(d2 - d1);
  }

  return {
    pixels,
    readMs: round(median(reads)),
    handleMs: round(median(handles)),
    warmMs: round(median(warms)),
    firstDrawMs: round(median(firsts)),
    secondDrawMs: round(median(seconds)),
    decodedMB: round(decodedMB),
  };
}

/** Second experiment: how the encoded bytes reach Skia.
 *
 *  `Skia.Data.fromURI` is what loadSkiaImage uses, and its own doc says it
 *  loads "either locally or remotely" — one code path for both, which for a
 *  local file means going through the platform's URL loading machinery to
 *  read a file that is sitting right there. `File.bytes()` reads it directly
 *  and `Skia.Data.fromBytes` wraps it. If the difference is large, the
 *  cheapest win available is not about decoding at all. */
export interface ReadRow {
  tier: string;
  fromUriMs: number;
  fromBytesMs: number;
  kb: number;
}

async function sampleRead(uri: string): Promise<Omit<ReadRow, 'tier'>> {
  const viaUri: number[] = [];
  const viaBytes: number[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    const a0 = now();
    await Skia.Data.fromURI(uri);
    viaUri.push(now() - a0);

    const b0 = now();
    const bytes = await new File(uri).bytes();
    Skia.Data.fromBytes(bytes);
    viaBytes.push(now() - b0);
  }
  return {
    fromUriMs: round(median(viaUri)),
    fromBytesMs: round(median(viaBytes)),
    kb: Math.round(new File(uri).size / 1024),
  };
}

function readTable(rows: ReadRow[]): string {
  const head = ['tier', 'KB', 'Data.fromURI', 'File.bytes+fromBytes'];
  const body = rows.map((r) => [r.tier, `${r.kb}`, `${r.fromUriMs}`, `${r.fromBytesMs}`]);
  const widths = head.map((_, c) => Math.max(head[c]!.length, ...body.map((row) => row[c]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ');
  return [line(head), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)].join('\n');
}

function table(rows: BenchRow[]): string {
  const head = ['tier', 'warm', 'pixels', 'read', 'handle', 'warm ms', 'DRAW 1', 'draw 2', 'MB'];
  const body = rows.map((r) => [
    r.tier,
    r.warm,
    r.pixels,
    `${r.readMs}`,
    `${r.handleMs}`,
    `${r.warmMs}`,
    `${r.firstDrawMs}`,
    `${r.secondDrawMs}`,
    `${r.decodedMB}`,
  ]);
  const widths = head.map((_, c) => Math.max(head[c].length, ...body.map((row) => row[c].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  return [line(head), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)].join('\n');
}

/** The sources to sweep. Chosen to span the pixel counts the app actually
 *  draws, because everything here is expected to scale with pixels and a
 *  single size cannot show that:
 *
 *    - the largest ORIGINAL on the device (a 12MP camera-roll import),
 *    - its `stage` and `card` derivatives, generated here so this works
 *      against projects that predate those tiers,
 *    - one real VERSION file — what the rail actually steps through, which
 *      is whatever the provider returned and is typically far smaller than
 *      the original it came from.
 *
 *  That last one matters more than it looks. If version files are small, the
 *  rail's cost was never the decode, and no amount of decode warming will
 *  change it. */
async function tiers(): Promise<{ label: string; uri: string }[]> {
  const index = await readIndex();
  if (index.projects.length === 0) throw new Error('no projects — import a photo first');

  const projects = (
    await Promise.all(index.projects.map((p) => readProjectDocument(p.id)))
  ).filter((p): p is NonNullable<typeof p> => p !== null);
  if (projects.length === 0) throw new Error('no readable project documents');

  const withUri = projects.map((p) => ({
    project: p,
    original: originalVersion(p),
    uri: resolveProjectPath(p.id, originalVersion(p).path),
  }));
  const biggest = withUri.reduce((a, b) =>
    a.original.width * a.original.height >= b.original.width * b.original.height ? a : b,
  );

  const stage = await generateStage(biggest.uri, biggest.original.width, biggest.original.height);
  const card = await generateCard(biggest.uri, biggest.original.width, biggest.original.height);

  const kb = (uri: string) => Math.round(new File(uri).size / 1024);
  const out = [
    { label: `orig ${kb(biggest.uri)}KB`, uri: biggest.uri },
    { label: `stage ${kb(stage.uri)}KB`, uri: stage.uri },
    { label: `card ${kb(card.uri)}KB`, uri: card.uri },
  ];

  // The rail's real payload: the newest version of whichever project has the
  // most of them.
  const railProject = projects.reduce((a, b) => (a.versions.length >= b.versions.length ? a : b));
  const newest = railProject.versions[railProject.versions.length - 1];
  if (newest && newest.kind !== 'original') {
    const uri = resolveProjectPath(railProject.id, newest.path);
    out.push({ label: `version ${kb(uri)}KB`, uri });
  }
  return out;
}

/** Holds `count` decoded stage images at once and leaves them alive for
 *  `holdMs`, so the process footprint can be sampled from outside. JS cannot
 *  see its own native memory; the number that matters is RSS, measured on
 *  the host while this window is open. */
export async function holdDecoded(uri: string, count: number, holdMs: number): Promise<void> {
  const held: SkImage[] = [];
  for (let i = 0; i < count; i += 1) {
    const data = await Skia.Data.fromURI(uri);
    const img = Skia.Image.MakeImageFromEncoded(data);
    if (!img) continue;
    forceDecode(img); // a lazy handle occupies nothing; decode it for real
    held.push(img);
  }
  say(`HOLD-OPEN count=${count} — sample RSS now`);
  await new Promise((r) => setTimeout(r, holdMs));
  say('HOLD-CLOSE');
  held.forEach((img) => img.dispose());
}

export async function runDecodeBenchmark(): Promise<string> {
  log = benchFile('bench.log');
  if (log.exists) log.delete();
  log.create();

  say(`start — dest ${DEST_W}x${DEST_H}, median of ${RUNS} runs, fresh handle per run`);
  const sources = await tiers();
  const rows: BenchRow[] = [];
  for (const src of sources) {
    for (const warm of ['none', 'readPixels', 'offscreenDraw'] as Warm[]) {
      say(`measuring ${src.label} / warm=${warm}`);
      rows.push({ tier: src.label, warm, ...(await sample(src.uri, warm)) });
    }
  }

  const readRows: ReadRow[] = [];
  for (const src of sources) {
    say(`measuring read path for ${src.label}`);
    readRows.push({ tier: src.label, ...(await sampleRead(src.uri)) });
  }

  const report = `${table(rows)}\n\nGetting the encoded bytes into Skia:\n${readTable(readRows)}`;
  const out = benchFile('report.txt');
  if (out.exists) out.delete();
  out.create();
  out.write(report);
  say('results written to report.txt');

  // Memory, in three phases with room to sample between them: a quiet
  // baseline, then N decoded stage images alive at once, then released.
  say('BASELINE-OPEN — nothing held');
  await new Promise((r) => setTimeout(r, 5000));
  say('BASELINE-CLOSE');
  await holdDecoded(sources[1]!.uri, 6, 8000);
  say('settling');
  await new Promise((r) => setTimeout(r, 5000));
  say('done');

  return report;
}
