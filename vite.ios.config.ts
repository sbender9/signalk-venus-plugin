import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const stub = (name: string) =>
  fileURLToPath(new URL(`src/ios-shims/${name}.ts`, import.meta.url))

// One self-contained script for WilhelmSK's JavaScript engine: no modules,
// no Node built-ins. It only converts messages, so the file log and debug
// output are stubbed out.
export default defineConfig({
  resolve: {
    alias: { 'node:fs': stub('fs'), debug: stub('debug') }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2020',
    minify: false,
    lib: {
      entry: 'src/ios.ts',
      formats: ['iife'],
      name: 'venusToSignalK',
      fileName: () => 'ios_venus.js'
    }
  }
})
