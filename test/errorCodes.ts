import { describe, it, expect } from 'vitest'
import { ServerAPI } from '@signalk/server-api'
import { convertErrorToNotification, Message } from '../src/venusToDeltas.js'

const app = { getSelfPath: () => undefined } as unknown as ServerAPI

function message(senderName: string, value: number, text?: string): Message {
  return {
    path: '/ErrorCode',
    instanceName: '288',
    senderName,
    value,
    text
  }
}

function errorText(senderName: string, value: number, text?: string) {
  const value_ = convertErrorToNotification(
    app,
    message(senderName, value, text),
    'notifications.electrical.solar.288.error'
  ) as { state: string; message: string }
  return value_.message
}

describe('charger error codes', () => {
  it('names a code the map did not have, such as 26, as the GX does', () => {
    expect(errorText('com.victronenergy.solarcharger.288', 26)).to.equal(
      'Charger terminal overheat'
    )
    expect(errorText('com.victronenergy.solarcharger.288', 33)).to.equal(
      'Input high voltage'
    )
    expect(errorText('com.victronenergy.solarcharger.288', 222)).to.equal(
      'Charger solar connect failed'
    )
  })

  it('names the codes of AC chargers, Multi RS, Inverter RS and Orion Smart DC-DC too', () => {
    expect(errorText('com.victronenergy.charger.274', 20)).to.equal(
      'Charger bulk time expired'
    )
    expect(errorText('com.victronenergy.charger.274', 37)).to.equal(
      'Input voltage absent'
    )
    expect(errorText('com.victronenergy.multi.276', 67)).to.equal(
      'BMS connection lost'
    )
    expect(errorText('com.victronenergy.inverter.278', 50)).to.equal(
      'Inverter overload'
    )
    expect(errorText('com.victronenergy.dcdc.277', 26)).to.equal(
      'Charger terminal overheat'
    )
  })

  it('never shows "undefined" for a code without a name', () => {
    expect(errorText('com.victronenergy.solarcharger.288', 999)).to.equal(
      'Unknown Error 999'
    )
    expect(
      errorText('com.victronenergy.solarcharger.288', 999, 'Something odd')
    ).to.equal('Unknown Error 999: Something odd')
  })

  it('does not apply the charger texts to other services', () => {
    expect(errorText('com.victronenergy.vebus.276', 26)).to.equal(
      'Unknown Error 26'
    )
  })

  it('raises an alarm with the default method', () => {
    const value = convertErrorToNotification(
      app,
      message('com.victronenergy.solarcharger.288', 26),
      'notifications.electrical.solar.288.error'
    )
    expect(value).to.deep.equal({
      state: 'alarm',
      message: 'Charger terminal overheat',
      method: ['visual', 'sound']
    })
  })
})
