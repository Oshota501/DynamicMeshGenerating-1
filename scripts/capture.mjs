/**
 * Renders the examples in headless Chrome (WebGPU on Metal or SwiftShader) and writes the
 * README images to spec/images/. Start the examples first with `npm run examples`.
 *
 * Usage: node scripts/capture.mjs [sea|wall|spheres|blackhole|physics|forest|rain|mirror-lake|aurora-fjord ...]
 * Environment: EXAMPLES_URL (default http://localhost:5173), CHROME_PATH (platform default).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import gifenc from 'gifenc'

const { GIFEncoder, applyPalette, quantize } = gifenc

/** Examples server URL. */
const base = process.env.EXAMPLES_URL ?? 'http://localhost:5173'
/** Chrome executable. */
const executablePath = process.env.CHROME_PATH ?? (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : '/usr/bin/google-chrome')
/** Examples to capture. */
const only = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ['sea', 'wall', 'spheres', 'blackhole', 'physics', 'forest', 'rain', 'mirror-lake', 'aurora-fjord'])
/** Use the native Metal backend on macOS. Forcing Vulkan there causes a WebGL fallback. */
const args = [
  '--enable-unsafe-webgpu',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
]
if (process.platform !== 'darwin') {
  args.push('--enable-features=Vulkan,WebGPUService', '--use-angle=vulkan', '--use-vulkan=swiftshader', '--no-sandbox')
}

/**
 * Opens an example page and waits until it exposes `window.capture`.
 *
 * @param {import('playwright-core').Browser} browser - Browser to use.
 * @param {string} page - Page name without extension.
 * @param {number} width - Viewport width.
 * @param {number} height - Viewport height.
 * @param {string} [query] - Extra URL parameters, starting with `&`.
 * @returns {Promise<import('playwright-core').Page>} The ready page.
 */
async function open(browser, page, width, height, query = '') {
  const tab = await browser.newPage({ viewport: { width, height } })
  tab.on('pageerror', (e) => console.error(`[${page}]`, e.message))
  tab.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && console.error(`[${page}]`, m.text()))
  await tab.goto(`${base}/${page}.html?capture&t=0${query}`)
  await tab.waitForFunction(() => typeof window.capture === 'function', null, { timeout: 600000 })
  return tab
}

/**
 * Writes a PNG still at a given time.
 *
 * @param {import('playwright-core').Page} tab - Ready page.
 * @param {number} t - Time in seconds.
 * @param {string} file - Output path.
 */
async function still(tab, t, file) {
  const url = await tab.evaluate((time) => window.capture(time), t)
  writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'))
  console.log('wrote', file)
}

/**
 * Writes an animated GIF of evenly spaced frames.
 *
 * @param {import('playwright-core').Page} tab - Ready page.
 * @param {number} t0 - Start time in seconds.
 * @param {number} t1 - End time in seconds.
 * @param {number} frames - Frame count.
 * @param {number} delayMs - Delay per frame.
 * @param {string} file - Output path.
 * @param {number} [width] - Frame width in CSS pixels.
 * @param {number} [height] - Frame height in CSS pixels.
 * @param {number} [blend] - Extra frames to dissolve into the start of a fixed-camera loop.
 */
async function gif(tab, t0, t1, frames, delayMs, file, width = 480, height = 270, blend = 0) {
  const size = tab.viewportSize()
  await tab.setViewportSize({ width, height })
  await tab.waitForTimeout(500)
  const frame = await tab.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  // Warm up once at the new size so the first recorded frame is complete.
  await tab.evaluate((time) => window.capture(time, true), t0)
  const encoder = GIFEncoder()
  const step = (t1 - t0) / frames
  let palette, previous
  for (let i = 0; i < frames; i++) {
    const t = t0 + step * i
    const b64 = await tab.evaluate((time) => window.capture(time, true), t)
    const rgba = new Uint8Array(Buffer.from(b64, 'base64'))
    if (!blend) {
      const colors = quantize(rgba, 256)
      encoder.writeFrame(applyPalette(rgba, colors), frame.width, frame.height, { palette: colors, delay: delayMs })
      continue
    }
    // Cross-fade into the moments just before the first frame so motion never reverses.
    if (i >= frames - blend) {
      const head = await tab.evaluate((time) => window.capture(time, true), t0 + (i - frames) * step)
      const next = Buffer.from(head, 'base64')
      const weight = (i - frames + blend + 1) / (blend + 1)
      for (let j = 0; j < rgba.length; j++) rgba[j] = Math.round(rgba[j] * (1 - weight) + next[j] * weight)
    }
    // A shared palette keeps the sky steady. Index 255 retains unchanged pixels between frames.
    palette ??= quantize(rgba, 255)
    const pixels = applyPalette(rgba, palette)
    const delta = pixels.slice()
    if (previous) {
      for (let j = 0; j < pixels.length; j++) if (pixels[j] === previous[j]) delta[j] = 255
    }
    encoder.writeFrame(delta, frame.width, frame.height, {
      palette: previous ? undefined : [...palette, [0, 0, 0]],
      delay: delayMs, transparent: !!previous, transparentIndex: 255, dispose: 1,
    })
    previous = pixels
  }
  encoder.finish()
  writeFileSync(file, encoder.bytes())
  await tab.setViewportSize(size)
  console.log('wrote', file)
}

mkdirSync('spec/images', { recursive: true })
const browser = await chromium.launch({ executablePath, args })
try {
  if (only.has('sea')) {
    const sea = await open(browser, 'sea', 960, 540)
    await still(sea, 2, 'spec/images/sea.png')
    await gif(sea, 0, 3, 24, 125, 'spec/images/sea.gif')
    await sea.close()
  }
  if (only.has('wall')) {
    const wall = await open(browser, 'wall', 960, 540)
    await still(wall, 0, 'spec/images/wall-before.png')
    await still(wall, 10, 'spec/images/wall-after.png')
    await gif(wall, 0, 7, 14, 400, 'spec/images/wall.gif')
    await wall.close()
  }
  if (only.has('spheres')) {
    const spheres = await open(browser, 'spheres', 960, 540)
    await still(spheres, 1.5708, 'spec/images/spheres-apart.png')
    await still(spheres, -1.5708, 'spec/images/spheres-merged.png')
    await gif(spheres, 0, 2 * Math.PI, 24, 120, 'spec/images/spheres.gif')
    await spheres.close()
  }
  if (only.has('blackhole')) {
    const blackhole = await open(browser, 'blackhole', 960, 540)
    await still(blackhole, 2, 'spec/images/blackhole.png')
    await gif(blackhole, 0, 6, 24, 250, 'spec/images/blackhole.gif')
    await blackhole.close()
    const grid = await open(browser, 'blackhole', 960, 540, '&sky=grid')
    await still(grid, 2, 'spec/images/blackhole-grid.png')
    await grid.close()
    const above = await open(browser, 'blackhole', 960, 540, '&elevation=35')
    await still(above, 2, 'spec/images/blackhole-above.png')
    await above.close()
  }
  if (only.has('mirror-lake')) {
    const lake = await open(browser, 'mirror-lake', 1280, 720)
    await still(lake, 2, 'spec/images/mirror-lake.png')
    await gif(lake, 2, 7.76, 72, 80, 'spec/images/mirror-lake.gif', 768, 432, 8)
    await lake.close()
  }
  if (only.has('aurora-fjord')) {
    // The still catches a meteor; the GIF follows the folds of the aurora through it.
    const fjord = await open(browser, 'aurora-fjord', 1280, 720)
    await still(fjord, 27.55, 'spec/images/aurora-fjord.png')
    await gif(fjord, 24.4, 30.4, 72, 83, 'spec/images/aurora-fjord.gif', 768, 432, 8)
    await fjord.close()
  }
  if (only.has('physics')) {
    const physics = await open(browser, 'physics', 960, 540)
    await still(physics, 6, 'spec/images/physics.png')
    await gif(physics, 0, 8, 48, 166, 'spec/images/physics.gif')
    await physics.close()
  }
  if (only.has('forest')) {
    const forest = await open(browser, 'forest', 960, 540)
    await still(forest, 6, 'spec/images/forest.png')
    await gif(forest, 4, 10, 36, 166, 'spec/images/forest.gif')
    await forest.close()
  }
  if (only.has('rain')) {
    // The still shows a merge in progress; the GIF follows a pair from the catch-up to the exit.
    const rain = await open(browser, 'rain', 960, 540)
    await still(rain, 7.25, 'spec/images/rain.png')
    await gif(rain, 5.6, 9.2, 36, 100, 'spec/images/rain.gif', 640, 360)
    await rain.close()
  }
} finally {
  await browser.close()
}
