/**
 * Renders the examples in headless Chrome (WebGPU on SwiftShader, no GPU needed) and writes the
 * README images to spec/images/. Start the examples first with `npm run examples`.
 *
 * Usage: node scripts/capture.mjs [sea|wall|spheres|blackhole|physics|forest|rain ...]
 * Environment: EXAMPLES_URL (default http://localhost:5173), CHROME_PATH (default /usr/bin/google-chrome).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import gifenc from 'gifenc'

const { GIFEncoder, applyPalette, quantize } = gifenc

/** Examples server URL. */
const base = process.env.EXAMPLES_URL ?? 'http://localhost:5173'
/** Chrome executable. */
const executablePath = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
/** Examples to capture. */
const only = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ['sea', 'wall', 'spheres', 'blackhole', 'physics', 'forest', 'rain'])
/** Chrome flags that enable WebGPU on the SwiftShader software Vulkan driver. */
const args = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan,WebGPUService',
  '--use-angle=vulkan',
  '--use-vulkan=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--no-sandbox',
]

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
 */
async function gif(tab, t0, t1, frames, delayMs, file, width = 480, height = 270) {
  const size = tab.viewportSize()
  await tab.setViewportSize({ width, height })
  await tab.waitForTimeout(500)
  const frame = await tab.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  // Warm up once at the new size so the first recorded frame is complete.
  await tab.evaluate((time) => window.capture(time, true), t0)
  const encoder = GIFEncoder()
  for (let i = 0; i < frames; i++) {
    const t = t0 + ((t1 - t0) * i) / frames
    const b64 = await tab.evaluate((time) => window.capture(time, true), t)
    const rgba = new Uint8Array(Buffer.from(b64, 'base64'))
    const palette = quantize(rgba, 256)
    encoder.writeFrame(applyPalette(rgba, palette), frame.width, frame.height, { palette, delay: delayMs })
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
