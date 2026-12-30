import { describe, it, expect } from 'vitest'
import fs from 'fs'
//import readline from 'readline'
import { VenusToSignalK } from '../src/venusToDeltas.js'
import type { Delta, ServerAPI } from '@signalk/server-api'
import { Message } from '../src/venusToDeltas.js'

const files = [
  /*
  {
    name: 'mqtt',
    file: './test/mqtt-test.log',
    puts: [
      'electrical.switches.venus-1.state',
      'electrical.switches.venus-0.state',
      'electrical.chargers.257.bms.allowToCharge',
      'electrical.chargers.257.bms.allowToChargeRate',
      'electrical.chargers.257.bms.allowToDischarge',
      'electrical.chargers.257.mode',
      'electrical.chargers.257.modeNumber',
      'electrical.inverters.257.acin.currentLimit',
      'electrical.inverters.257.acin.1.currentLimit',
      'electrical.batteries.256.relay.state',
      'electrical.batteries.258.relay.state'
    ]
  },*/
  {
    name: 'dbus',
    file: './test/dbus-test.log',
    puts: [
      'electrical.inverters.257.acin.1.currentLimit',
      'electrical.chargers.257.bms.allowToDischarge',
      'electrical.inverters.257.acin.currentLimit',
      'electrical.chargers.257.mode',
      'electrical.chargers.257.modeNumber',
      'electrical.chargers.257.bms.allowToChargeRate',
      'electrical.chargers.257.bms.allowToCharge',
      'electrical.batteries.256.relay.state',
      'electrical.batteries.258.relay.state',
      'electrical.switches.venus-0.state',
      'electrical.switches.venus-1.state'
    ]
  },
  {
    name: 'vrm',
    file: './test/vrm-test.log',
    puts: [
      'electrical.batteries.289.relay.state',
      'electrical.solar.288.modeNumber',
      'electrical.solar.288.modeSwitch.state',
      'electrical.chargers.274.mode',
      'electrical.chargers.274.modeNumber',
      'electrical.inverters.274.acin.currentLimit',
      'electrical.inverters.274.acin.1.currentLimit',
      'electrical.inverters.274.acState.ignoreAcIn1.state',
      'electrical.switches.venus-1.state',
      'electrical.switches.venus-0.state',
      'electrical.switches.100.cabinLights.state',
      'electrical.switches.100.anchorWashdown.state',
      'electrical.switches.101.cockpitLights.state',
      'electrical.switches.101.foredeck.state',
      'electrical.switches.102.runningLights.state',
      'electrical.switches.gx.gxInternalRelay1.state'
    ]
  }
]

files.forEach((item) => {
  //console.log(`to delta from file ${item.file}`)

  const putRegistrations: string[] = []

  describe(`to delta from file ${item.file}`, () => {
    const reportFile = `./test/${item.name}.missing.report`
    fs.rmSync(reportFile, { force: true })
    const vsk = new VenusToSignalK(
      {
        getSelfPath: (_path: string) => undefined
      } as ServerAPI,
      {},
      (path, _m, _converter, _confirmChange, _putPath) => {
        console.log(`got put registration ${path}`)
        putRegistrations.push(path)
      }
    )

    const content = fs.readFileSync(item.file, 'utf-8')
    const lines = content.split(/\r?\n/)

    lines.forEach((line, index) => {
      //console.log(`input ${line}`)
      if (line.trim() === '') {
        return
      }
      try {
        const data = JSON.parse(line) as { message: Message; deltas: Delta[] }

        if (data.deltas.length === 0) {
          fs.appendFileSync(reportFile, `${JSON.stringify(data.message)}\n`)
        }

        it(`${data.message.senderName}:${data.message.path} line ${index + 1}`, () => {
          expect(vsk.toDelta(data.message)).to.deep.equal(data.deltas)
        })
      } catch (error) {
        console.error(
          `Error parsing line ${item.file}:${index + 1}: ${line}`,
          error
        )
      }
    })
  })

  describe(`put registrations for ${item.file}`, () => {
    it(`works`, () => {
      /*
      console.log(
        `put registrations for ${item.file}: ${JSON.stringify(putRegistrations)}`
      )
      */
      expect(putRegistrations).to.deep.members(item.puts)
    })
  })
})
