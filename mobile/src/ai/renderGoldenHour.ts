// mobile/src/ai/renderGoldenHour.ts
//
// Applies goldenHour.ts's transform to the actual source image via an
// offscreen Skia surface — the same idiom as rendering/exportBaker.ts. Not
// unit tested: jest-expo's Skia mock does not produce real pixels, so
// "genuinely different image" is verified on-device per
// plan/05-milestone-1.md Step 14's acceptance clause, not in CI.
import { BlendMode, Skia, TileMode, ImageFormat } from '@shopify/react-native-skia';
import { Directory, File, Paths } from 'expo-file-system';
import { v4 as uuidv4 } from 'uuid';
import { loadSkiaImage } from '../processing/skiaFilters';
import { buildGoldenHourMatrix, GOLDEN_HOUR_GRADIENT } from './goldenHour';

export interface RenderedEdit {
  uri: string;
  width: number;
  height: number;
}

/** Cache, not the photopilot/ document root — this mimics a server's
 *  short-lived signed download URL, which the persistence layer then copies
 *  into a project's versions/ via writeVersionFile. Purgeable by the OS at
 *  any time, which is correct for a file nothing has claimed yet. */
function mockOutputDir(): Directory {
  const dir = new Directory(Paths.cache, 'mock-provider');
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

export async function renderGoldenHour(sourceUri: string): Promise<RenderedEdit> {
  const image = await loadSkiaImage(sourceUri);
  const w = image.width();
  const h = image.height();

  const surface = Skia.Surface.Make(w, h);
  if (!surface) throw new Error('Failed to create mock-provider render surface');
  const canvas = surface.getCanvas();

  const basePaint = Skia.Paint();
  basePaint.setAntiAlias(true);
  basePaint.setColorFilter(Skia.ColorFilter.MakeMatrix(buildGoldenHourMatrix()));
  canvas.drawImageRect(image, Skia.XYWHRect(0, 0, w, h), Skia.XYWHRect(0, 0, w, h), basePaint);

  const { multiply, screen } = GOLDEN_HOUR_GRADIENT;

  const multiplyPaint = Skia.Paint();
  multiplyPaint.setShader(
    Skia.Shader.MakeLinearGradient(
      { x: 0, y: 0 },
      { x: 0, y: h },
      multiply.colors.map((c) => Skia.Color(c)),
      [...multiply.stops],
      TileMode.Clamp
    )
  );
  multiplyPaint.setBlendMode(BlendMode.Multiply);
  multiplyPaint.setAlphaf(multiply.opacity);
  canvas.drawRect(Skia.XYWHRect(0, 0, w, h), multiplyPaint);

  const diagonal = Math.hypot(w, h);
  const screenPaint = Skia.Paint();
  screenPaint.setShader(
    Skia.Shader.MakeRadialGradient(
      { x: w * screen.center.xFrac, y: h * screen.center.yFrac },
      diagonal * screen.diagonalFrac,
      screen.colors.map((c) => Skia.Color(c)),
      [...screen.stops],
      TileMode.Clamp
    )
  );
  screenPaint.setBlendMode(BlendMode.Screen);
  canvas.drawRect(Skia.XYWHRect(0, 0, w, h), screenPaint);

  const snapshot = surface.makeImageSnapshot();
  const bytes = snapshot.encodeToBytes(ImageFormat.JPEG, 90);

  const file = new File(mockOutputDir(), `${uuidv4()}.jpg`);
  if (!file.exists) file.create();
  file.write(bytes);

  return { uri: file.uri, width: w, height: h };
}
