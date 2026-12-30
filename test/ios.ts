import { describe, it, expect, beforeAll } from 'vitest'
import { build } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import type { Delta } from '@signalk/server-api'
import type { Message, PutRegistrar } from '../src/venusToDeltas.js'

type ToDelta = (m: Message) => Delta[]
type Sandbox = { getToDelta?: (putRegistrar: PutRegistrar) => ToDelta }

const messages: Message[] = [
  {
    instanceName: '0',
    path: '/Dc/Vebus/Power',
    senderName: 'com.victronenergy.system.0',
    topic: 'N/985dadcb01dd/system/0/Dc/Vebus/Power',
    value: 282
  },
  {
    instanceName: '93',
    path: '/Position/Latitude',
    senderName: 'com.victronenergy.gps.93',
    topic: 'N/c0619ab4e25c/gps/93/Position/Latitude',
    value: '39.06312942504883'
  },
  {
    instanceName: '93',
    path: '/Position/Longitude',
    senderName: 'com.victronenergy.gps.93',
    topic: 'N/c0619ab4e25c/gps/93/Position/Longitude',
    value: '139.06312942504883'
  }
]

// The bundle runs in a context with nothing but the language built-ins, as
// in the app: no require, no process, no Node modules.
describe('iOS bundle', () => {
  const sandbox: Sandbox = {}

  beforeAll(async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'venus-ios-'))
    await build({
      configFile: 'vite.ios.config.ts',
      logLevel: 'silent',
      build: { outDir }
    })
    const code = fs.readFileSync(path.join(outDir, 'ios_venus.js'), 'utf-8')
    fs.rmSync(outDir, { recursive: true })
    vm.runInNewContext(code, vm.createContext(sandbox))
  }, 60000)

  it('sets getToDelta', () => {
    expect(typeof sandbox.getToDelta).toBe('function')
  })

  it('converts messages as the plugin does', () => {
    const toDelta = sandbox.getToDelta?.(() => undefined)
    const values = messages.flatMap((m) =>
      (toDelta?.(m) ?? []).flatMap((delta) =>
        delta.updates.flatMap((u) => ('values' in u ? u.values : []))
      )
    )
    expect(JSON.parse(JSON.stringify(values))).toEqual([
      { path: 'electrical.venus.vebusDcPower', value: 282 },
      {
        path: 'navigation.position',
        value: {
          latitude: '39.06312942504883',
          longitude: '139.06312942504883'
        }
      }
    ])
  })

  it('registers PUT paths', () => {
    const puts: string[] = []
    const toDelta = sandbox.getToDelta?.((path) => {
      puts.push(path)
    })
    toDelta?.({
      instanceName: '0',
      path: '/Relay/0/State',
      senderName: 'com.victronenergy.system',
      value: 1
    })
    expect(puts).toContain('electrical.switches.venus-0.state')
  })
})
