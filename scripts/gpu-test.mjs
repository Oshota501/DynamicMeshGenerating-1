/**
 * Runs test/gpu/check.ts in headless Chrome with WebGPU (SwiftShader, no GPU needed) and prints the results.
 * Exits with status 1 when a check fails. Environment: CHROME_PATH (default /usr/bin/google-chrome),
 * GPU_TEST_HEADED=1 to use the real GPU in a visible window instead.
 */
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

/** Repository root. */
const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const server = await createServer({
  root: resolve(root, 'test/gpu'),
  configFile: false,
  logLevel: 'warn',
  resolve: { alias: { 'dynamic-mesh-generating': resolve(root, 'src/index.ts') } },
  server: { port: 5174, strictPort: true },
})
await server.listen()
const headed = process.env.GPU_TEST_HEADED === '1'
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: !headed,
  args: headed
    ? ['--enable-unsafe-webgpu']
    : [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan,WebGPUService',
        '--use-angle=vulkan',
        '--use-vulkan=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--no-sandbox',
      ],
})
let failed = 0
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.error('[pageerror]', e.message))
  page.on('console', (m) => m.type() === 'error' && console.error('[console]', m.text()))
  await page.goto('http://localhost:5174/index.html')
  await page.waitForFunction(() => Array.isArray(window.results), null, { timeout: 600000 })
  const results = await page.evaluate(() => window.results)
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`)
    if (!r.ok) failed++
  }
  console.log(`\n${results.length - failed} passed, ${failed} failed`)
} finally {
  await browser.close()
  await server.close()
}
process.exit(failed ? 1 : 0)
