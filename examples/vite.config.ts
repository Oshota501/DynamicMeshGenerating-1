/**
 * Vite configuration for the examples. The package name is aliased to the local sources so the
 * examples run without a build; an application that installed the package resolves it normally.
 */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

/** Directory of this config file. */
const here = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    alias: process.env.DMG_USE_PACKAGE ? {} : { 'dynamic-mesh-generating': resolve(here, '../src/index.ts') },
  },
  build: {
    target: 'es2022',
    outDir: resolve(here, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(here, 'index.html'),
        sea: resolve(here, 'sea.html'),
        wall: resolve(here, 'wall.html'),
        spheres: resolve(here, 'spheres.html'),
        blackhole: resolve(here, 'blackhole.html'),
        grassland: resolve(here, 'grassland.html'),
        'mirror-lake': resolve(here, 'mirror-lake.html'),
        'aurora-fjord': resolve(here, 'aurora-fjord.html'),
        physics: resolve(here, 'physics.html'),
        forest: resolve(here, 'forest.html'),
        rain: resolve(here, 'rain.html'),
      },
    },
  },
})
