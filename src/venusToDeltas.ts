/* eslint-disable @typescript-eslint/no-explicit-any */

import Debug from 'debug'
import { ServerAPI, Delta, SourceRef, Path } from '@signalk/server-api'
import fs from 'fs'

import {
  getMappings,
  getDIMappings,
  getRegExMappings,
  VenusToSignalKMappings,
  VenusToSignalKMapping,
  PutConversion,
  PutConfirmChange,
  VenusToSignalKRegExMapping
} from './mappings'

const debug = Debug('signalk-venus-plugin:venusToDeltas')

export type Message = {
  path: string
  venusName?: string
  instanceName: string
  senderName: string
  topic?: string
  value: any
  text?: string
  fluidType?: number
  temperatureType?: number
  switchType?: number
}

export class VenusToSignalK {
  private venusToSignalKMapping: VenusToSignalKMappings = {}
  private digitalInputsMappings: VenusToSignalKMappings = {}
  private regexMappings: VenusToSignalKRegExMapping[] = []
  private unmatchedPaths: string[] = []
  private makeTestLog: boolean = false
  private logged: string[] = []

  constructor(
    private app: ServerAPI,
    private options: any,
    private state: any,
    private putRegistrar: (
      path: string,
      m: Message,
      converter: PutConversion | undefined,
      confirmChange: PutConfirmChange | undefined,
      putPath: string | undefined
    ) => void
  ) {
    state.knownPaths = []
    state.knownSenders = []
    state.sentModeMeta = false
    state.loggedUnknowns = []

    for (const [key, value] of Object.entries(
      getMappings(app, options, state)
    )) {
      this.venusToSignalKMapping[key] = !Array.isArray(value) ? [value] : value
    }
    for (const [key, value] of Object.entries(getDIMappings(app, options))) {
      this.digitalInputsMappings[key] = !Array.isArray(value) ? [value] : value
    }

    this.regexMappings = getRegExMappings(app, options, state)
  }

  toDelta(m: Message): Delta[] {
    const deltas: Delta[] = []

    debug('%j', m)

    if (!m.senderName) {
      return deltas
    }

    if (m.senderName && this.state.knownSenders.indexOf(m.senderName) == -1) {
      this.state.knownSenders.push(m.senderName)
    }

    if (
      this.options.ignoredSenders &&
      this.options.ignoredSenders.indexOf(m.senderName) != -1
    ) {
      return deltas
    }

    if (m.path.startsWith('/Alarms')) {
      const delta = this.getAlarmDelta(m)
      if (delta) {
        deltas.push(delta)
      }
      this.logTestMessage(m, deltas)
      return deltas
    }

    let mappings: VenusToSignalKMapping[] | undefined = undefined

    if (this.unmatchedPaths.indexOf(m.path) !== -1) {
      return deltas
    }

    if (m.senderName.startsWith('com.victronenergy.digitalinput')) {
      mappings = this.digitalInputsMappings[m.path] as VenusToSignalKMapping[]
    } else {
      mappings = this.venusToSignalKMapping[m.path] as VenusToSignalKMapping[]
      if (!mappings) {
        for (const mapping of this.regexMappings) {
          if (mapping.regex.test(m.path)) {
            mappings = mapping.mappings
            break
          }
        }
      }
    }

    if (mappings === undefined || mappings.length === 0) {
      this.unmatchedPaths.push(m.path)
      /*
      if ( this.state.loggedUnknowns.indexOf(m.path) == -1) {
        console.log(JSON.stringify(m))
        this.state.loggedUnknowns.push(m.path)
      }
      */
      return deltas
    }

    if (m.venusName === undefined) {
      m.venusName = 'venus'
    }

    mappings.forEach((mapping) => {
      let theValue = m.value

      if (
        (mapping.requiresInstance === undefined || mapping.requiresInstance) &&
        m.instanceName === undefined
      ) {
        debug(`mapping: skipping: ${m.senderName} ${mapping.requiresInstance}`)
        return
      }

      const thePath =
        typeof mapping.path === 'function' ? mapping.path(m) : mapping.path

      if (thePath === undefined) {
        return
      }

      if (mapping.conversion && !Array.isArray(theValue) && theValue != null) {
        theValue = mapping.conversion(m, thePath, false)
      }

      if (Array.isArray(theValue)) {
        // seem to get this for unknown values
        theValue = null
      }

      if (
        !mapping.sendNulls &&
        (theValue === undefined || theValue === null) &&
        this.state.knownPaths.indexOf(thePath) === -1
      ) {
        debug('mapping: no value')
        return
      }

      if (thePath !== undefined && theValue !== undefined) {
        if (this.state.knownPaths.indexOf(thePath) == -1) {
          this.state.knownPaths.push(thePath)
          if (this.app) {
            let meta: any = {}
            if (mapping.units) {
              meta.units = mapping.units
            }

            if (mapping.meta) {
              const mappingMeta =
                typeof mapping.meta === 'function'
                  ? mapping.meta(m)
                  : mapping.meta
              if (mappingMeta) {
                meta = { ...meta, ...mappingMeta }
              }
            }

            if (Object.keys(meta).length > 0) {
              //console.log(`sending meta for ${thePath}: ${JSON.stringify(meta)}`)
              const delta: Delta = {
                updates: [
                  {
                    meta: [{ path: thePath as Path, value: meta }]
                  }
                ]
              }
              deltas.push(delta)
            }
          }

          const putSupport = mapping.putSupport && mapping.putSupport(m)
          if (putSupport && this.putRegistrar) {
            let putPath
            if (putSupport.putPath) {
              putPath = putSupport.putPath(m)
            }
            this.putRegistrar(
              thePath,
              m,
              putSupport.conversion,
              putSupport.confirmChange,
              putPath
            )
          }
        }
        if (
          !this.options.blacklist ||
          this.options.blacklist.indexOf(thePath) == -1
        ) {
          const delta = makeDelta(this.app, m, thePath, theValue)

          deltas.push(delta)
        }
      }
    })

    debug(`produced ${deltas.length} deltas`)
    this.logTestMessage(m, deltas)
    return deltas
  }

  getKnownPaths() {
    return this.state.knownPaths
  }

  getKnownSenders() {
    return this.state.knownSenders
  }

  hasCustomName(service: string) {
    return servicesWithCustomNames.indexOf(service) != -1
  }

  private getAlarmDelta(msg: Message) {
    if (msg.senderName.startsWith('com.victronenergy.tank')) {
      //ignore for now
      return
    }

    let name = msg.path.substring(1).replace(/\//g, '.') // alarms.LowVoltage
    name = name.substring(name.indexOf('.') + 1) // LowVoltate
    name = name.charAt(0).toLowerCase() + name.substring(1) // lowVoltate

    let path = makePath(msg, `${msg.instanceName}.${name}`)
    if (!path) {
      path = `electrical.venus.${msg.instanceName}.${name}`
    }
    const npath = 'notifications.' + path
    const value = this.convertAlarmToNotification(msg, npath)
    return value ? makeDelta(this.app, msg, npath, value) : null
  }

  private convertAlarmToNotification(m: Message, path: string) {
    let value
    let message

    if (!this.app || !this.app.getSelfPath) {
      return
    }

    if (typeof m.value === 'string') {
      message = m.value
    } else {
      message = m.path.split('/')[2]
    }
    const existing = this.app.getSelfPath(path)
    if (m.value == null || m.value == 0) {
      if (existing && existing.value && existing.value.state !== 'normal') {
        value = { state: 'normal', message: message }
      }
    } else {
      let method = ['visual', 'sound']
      // a notification cleared to normal carries no method
      if (existing && existing.value && Array.isArray(existing.value.method)) {
        method = existing.value.method
      }

      value = {
        state: m.value == 1 ? 'warn' : 'alarm',
        message: message,
        method
      }
    }

    return value
  }

  private logTestMessage(message: Message, deltas: any[]) {
    if (
      this.makeTestLog &&
      this.logged.indexOf(message.senderName + message.path) === -1
    ) {
      this.logged.push(message.senderName + message.path)
      const log = {
        message: message,
        deltas: deltas
      }
      fs.appendFileSync(
        '/tmp/signalk-venus-test.log',
        JSON.stringify(log) + '\n'
      )
    }
  }
}

export function convertErrorToNotification(
  app: ServerAPI,
  m: Message,
  path: string
) {
  let value

  const existing = app.getSelfPath(path)

  if (m.value == 0) {
    if (existing && existing.value && existing.value.state !== 'normal') {
      value = { state: 'normal', message: 'No Error' }
    }
  } else {
    let msg
    if (chargerErrorServices.some((s) => m.senderName.startsWith(s))) {
      msg = chargerErrorCodeMap[m.value]
    }

    if (!msg) {
      // Over MQTT a message has no text: never show "undefined".
      msg = m.text
        ? `Unknown Error ${m.value}: ${m.text}`
        : `Unknown Error ${m.value}`
    }

    let method = ['visual', 'sound']
    // a notification cleared to normal carries no method
    if (existing && existing.value && Array.isArray(existing.value.method)) {
      method = existing.value.method
    }

    value = {
      state: 'alarm',
      message: msg,
      method
    }
  }

  return value
}

export function percentToRatio(msg: Message) {
  return msg.value / 100.0
}

const stateMaps: { [key: string]: { [key: number]: string } } = {
  'com.victronenergy.solarcharger': {
    0: 'not charging',
    2: 'other',
    3: 'bulk',
    4: 'absorption',
    5: 'float',
    6: 'other',
    7: 'equalize',
    245: 'wake up',
    252: 'external control'
  },

  'com.victronenergy.vebus': {
    0: 'off',
    1: 'low power',
    2: 'fault',
    3: 'bulk',
    4: 'absorption',
    5: 'float',
    6: 'storage',
    7: 'equalize',
    8: 'passthru',
    9: 'inverting',
    10: 'power assist',
    11: 'power supply',
    244: 'sustain',
    245: 'wake up',
    252: 'external control'
  },

  'com.victronenergy.charger': {
    0: 'off',
    1: 'low power mode',
    2: 'fault',
    3: 'bulk',
    4: 'absorption',
    5: 'float',
    6: 'storage',
    7: 'equalize',
    8: 'passthru',
    9: 'inverting',
    10: 'power assist',
    11: 'power supply',
    252: 'bulk protection'
  },

  'com.victronenergy.inverter': {
    0: 'off',
    1: 'low power mode',
    2: 'fault',
    9: 'inverting'
  },

  'com.victronenergy.alternator': {
    0: 'off',
    1: 'bulk',
    2: 'fault',
    3: 'bulk',
    4: 'absorption',
    5: 'float',
    6: 'storage',
    7: 'equalize',
    252: 'external control'
  },

  'com.victronenergy.dcdc': {
    0: 'off',
    1: 'bulk',
    2: 'absorbtion',
    5: 'float',
    7: 'Ext Control',
    6: 'storage',
    8: 'disabled',
    9: 'float',
    11: 'power supply'
  },

  'com.victronenergy.generator': {
    0: 'stopped',
    1: 'running',
    2: 'warm uo',
    3: 'cool down',
    4: 'stopping',
    10: 'error'
  }
}

const systemStateMap: { [key: number]: string } = {
  0: 'off',
  1: 'low power',
  2: 'fault',
  3: 'bulk',
  4: 'absorption',
  5: 'float',
  6: 'storage',
  7: 'equalize',
  8: 'passthru',
  9: 'inverting',
  10: 'assisting',
  244: 'battery sustain',
  252: 'external control',
  256: 'discharging',
  257: 'sustain',
  258: 'recharge',
  259: 'scheduled recharge'
}

const mppOperationModeMap: { [key: number]: string } = {
  0: 'off',
  1: 'voltage/current limited',
  2: 'mppt active',
  255: 'not available'
}

function senderNamePrefix(senderName: string) {
  return senderName.substring(0, senderName.lastIndexOf('.'))
}

export function isVEBus(msg: Message) {
  return senderNamePrefix(msg.senderName) === 'com.victronenergy.vebus'
}

export function convertSystemState(msg: Message) {
  return systemStateMap[Number(msg.value)] || String(msg.value)
}
export function convertMppOperationMode(msg: Message) {
  return mppOperationModeMap[Number(msg.value)] || String(msg.value)
}

export function convertState(
  msg: Message,
  _path?: string,
  _forInverter?: boolean
) {
  const map = stateMaps[senderNamePrefix(msg.senderName)]
  return (map && map[Number(msg.value)]) || String(msg.value)
}

/*
function convertStateForVEBusInverter(msg: Message) {
return convertState(msg, undefined, true)
}
*/

const convertRunningByConditionMap: { [key: number]: string } = {
  0: 'stopped',
  1: 'manual',
  2: 'test run',
  3: 'loss of communication',
  4: 'soc',
  5: 'acload',
  6: 'battery current',
  7: 'battery voltage',
  8: 'inverter high temp',
  9: 'inverter overload'
}

export function convertRunningByConditionCode(msg: Message) {
  return convertRunningByConditionMap[msg.value] || String(msg.value)
}

const convertRuuivStatusMap: { [key: number]: string } = {
  0: 'ok',
  1: 'disconnected',
  2: 'short circuited',
  3: 'reverse polarity',
  4: 'unknown'
}

export function convertRuuivStatus(msg: Message) {
  return convertRuuivStatusMap[msg.value] || String(msg.value)
}

const servicesWithCustomNames: string[] = [
  'com.victronenergy.battery',
  'com.victronenergy.dcload',
  'com.victronenergy.dcdc',
  'com.victronenergy.solarcharger',
  'com.victronenergy.inverter',
  'com.victronenergy.vebus',
  'com.victronenergy.digitalinput',
  'com.victronenergy.switch'
]

const modeMaps: { [key: string]: { [key: number]: string } } = {
  'com.victronenergy.vebus': {
    1: 'charger only',
    2: 'inverter only',
    3: 'on',
    4: 'off'
  },
  'com.victronenergy.charger': {
    0: 'off',
    1: 'on',
    2: 'error',
    3: 'unavailable'
  },
  'com.victronenergy.solarcharger': {
    1: 'on',
    4: 'off'
  },
  'com.victronenergy.inverter': {
    2: 'on',
    4: 'off',
    5: 'eco'
  },
  'com.victronenergy.battery': {
    0: 'sleep',
    1: 'hibernation',
    2: 'standby',
    3: 'on'
  },
  'com.victronenergy.alternator': {
    0: 'standalone',
    1: 'master',
    2: 'slave'
  },
  'com.victronenergy.dcdc': {
    0: 'standalone',
    1: 'master',
    2: 'slave'
  }
}

const statePropName: { [key: string]: string } = {
  'com.victronenergy.vebus': 'chargingMode',
  'com.victronenergy.charger': 'chargingMode',
  'com.victronenergy.solarcharger': 'controllerMode',
  'com.victronenergy.inverter': 'inverterMode',
  'com.victronenergy.battery': 'mode',
  'com.victronenergy.alternator': 'chargingMode',
  'com.victronenergy.dcdc': 'chargingMode',
  'com.victronenergy.system': 'state'
}

export function getStatePropName(msg: Message) {
  return statePropName[senderNamePrefix(msg.senderName)] || 'state'
}

export function convertVeBusModeString(value: string) {
  const map = modeMaps['com.victronenergy.vebus']
  const entry = Object.entries(map).find((entry) => {
    return entry[1] === value
  })
  return entry !== undefined ? Number(entry[0]) : undefined
}

export function convertVeBusMode(value: any) {
  const modeMap = modeMaps['com.victronenergy.vebus']
  return (modeMap && modeMap[Number(value)]) || 'unknown'
}

export function convertMode(msg: Message) {
  const modeMap = modeMaps[senderNamePrefix(msg.senderName)]
  return (modeMap && modeMap[Number(msg.value)]) || 'unknown'
}

const acinSourceMap: { [key: number]: string } = {
  1: 'grid',
  2: 'genset',
  3: 'shore',
  240: 'battery'
}

export function convertSource(msg: Message) {
  return acinSourceMap[Number(msg.value)] || 'unknown'
}

/**
 * Services whose /ErrorCode carries Victron's charger error codes: the GX
 * decodes it with the same table on its pages for all of them (gui-v2
 * DevicePage_solarcharger, _charger, _multi, _inverter and _dcdc).
 */
const chargerErrorServices = [
  'com.victronenergy.solarcharger',
  'com.victronenergy.charger',
  'com.victronenergy.multi',
  'com.victronenergy.inverter',
  'com.victronenergy.dcdc'
]

/**
 * The texts the GX shows for those codes, from its own decoder
 * (victronenergy/veutil src/qt/charger_error.cpp). The codes and their
 * meaning are also on https://www.victronenergy.com/live/mppt-error-codes.
 */
const chargerErrorCodeMap: { [key: number]: string } = {
  0: 'No error',
  1: 'Battery high temperature',
  2: 'Battery high voltage',
  3: 'Battery Tsense miswired',
  4: 'Battery Tsense miswired',
  5: 'Battery Tsense missing',
  6: 'Battery Vsense miswired',
  7: 'Battery Vsense miswired',
  8: 'Battery Vsense missing',
  9: 'Battery high wire losses',
  10: 'Battery low voltage',
  11: 'Battery high ripple voltage',
  12: 'Battery low state of charge',
  13: 'Battery mid-point voltage issue',
  14: 'Battery temperature too low',
  15: 'Battery relay fault',
  16: 'Battery not found',
  17: 'Charger high temperature',
  18: 'Charger excessive current',
  19: 'Charger negative current',
  20: 'Charger bulk time expired',
  21: 'Charger current sensor issue',
  22: 'Internal Tsensor miswired',
  23: 'Internal Tsensor missing',
  24: 'Charger fan not detected',
  25: 'Charger fan over-current',
  26: 'Charger terminal overheat',
  27: 'Charger short circuit',
  28: 'Charger power stage issue',
  29: 'Over-charge protection',
  33: 'Input high voltage',
  34: 'Input excessive current',
  35: 'Input excessive power',
  36: 'Input polarity issue',
  37: 'Input voltage absent',
  38: 'Input shutdown (no retries)',
  39: 'Input shutdown (retry)',
  40: 'Input internal failure',
  41: 'PV isolation failure',
  42: 'PV isolation failure',
  43: 'Ground fault detected',
  50: 'Inverter overload',
  51: 'Inverter temp too high',
  52: 'Inverter peak current',
  53: 'Inverter internal DC level',
  54: 'Inverter wrong ACout level',
  55: 'Inverter powerstage fault',
  56: 'Inverter powerstage fault',
  57: 'Inverter connected to AC',
  58: 'Inverter powerstage fault',
  59: 'ACIN1 relay test fault',
  60: 'ACIN2 relay test fault',
  65: 'Device disappeared',
  66: 'Incompatible device',
  67: 'BMS connection lost',
  68: 'Network misconfigured',
  69: 'Network misconfigured',
  70: 'Network misconfigured',
  71: 'Network misconfigured',
  72: 'Phase rotation',
  73: 'Multiple AC inputs',
  74: 'Too many units in parallel',
  75: 'Network misconfigured',
  76: 'Network incomplete',
  77: 'Settings sync disabled',
  80: 'PV Input shutdown',
  81: 'PV Input shutdown',
  82: 'PV Input shutdown',
  83: 'PV Input shutdown',
  84: 'PV Input shutdown',
  85: 'PV Input shutdown',
  86: 'PV Input shutdown',
  87: 'PV Input shutdown',
  113: 'Memory write error',
  114: 'CPU temperature too high',
  115: 'Communication lost',
  116: 'Calibration data lost',
  117: 'Incompatible firmware',
  118: 'Incompatible hardware',
  119: 'Settings invalid',
  120: 'Reference voltage failed',
  121: 'Tester fail',
  122: 'History invalid',
  123: 'kWh counters invalid',
  150: 'Battery high temperature',
  151: 'Battery temperature too low',
  160: 'Charger high temperature',
  161: 'Charger short circuit',
  162: 'Charger power stage issue',
  180: 'Charger pre-charge failed',
  200: 'DC voltage error',
  201: 'DC voltage error',
  202: 'GFCI sensor error',
  203: '3V3 supply error',
  205: '5V supply error',
  212: '12V supply error',
  215: '15V supply error',
  220: 'Charger solar relay failed',
  221: 'Charger solar short',
  222: 'Charger solar connect failed'
}

export function kWhToJoules(m: Message) {
  return Number(m.value) * 3600000
}

export function ahToCoulomb(m: Message) {
  return Number(m.value) * 3600
}

export function celsiusToKelvin(m: Message) {
  return Number(m.value) + 273.15
}

export function degsToRad(m: Message) {
  return Number(m.value) * (Math.PI / 180.0)
}

const fluidTypeMapping: { [key: number]: string } = {
  0: 'fuel',
  1: 'freshWater',
  2: 'wasteWater',
  3: 'liveWell',
  4: 'lubrication',
  5: 'blackWater'
}

export function getFluidType(typeId: number) {
  return fluidTypeMapping[typeId] || 'unknown'
}

export function getTemperaturePath(
  m: Message,
  options: any,
  name = 'temperature'
) {
  if (options.temperatureMappings) {
    const mapping = options.temperatureMappings.find(
      (mapping: any) => mapping.venusId == m.instanceName
    )
    if (mapping) {
      let path = mapping.signalkPath
      if (name !== 'temperature') {
        const parts = path.split('.')
        path = parts.slice(0, parts.length - 1).join('.') + `.${name}`
      }
      return path
    }
  }

  if (m.temperatureType === 1) {
    return `environment.inside.refrigerator.${name}`
  } else {
    return `environment.venus.${m.instanceName}.${name}`
  }
}

const inputStateMapping: { [key: number]: string } = {
  0: 'Low',
  1: 'High',
  2: 'Off',
  3: 'On',
  4: 'No',
  5: 'Yes',
  6: 'Open',
  7: 'Closed',
  8: 'Alarm',
  9: 'OK',
  10: 'Running',
  11: 'Stopped'
}

export function mapInputState(msg: Message) {
  return inputStateMapping[Number(msg.value)] || 'unknown'
}

function makeDelta(
  app: ServerAPI,
  m: Message,
  path: string,
  value: any
): Delta {
  const delta: Delta = {
    updates: [
      {
        $source: `venus.${m.senderName.replace(/\:/g, '')}` as SourceRef,
        values: [
          {
            path: path as Path,
            value: value
          }
        ]
      }
    ]
  }

  return delta
}

export const modeNumberMeta = {
  displayName: 'Inverter Mode Number',
  type: 'multiple',
  possibleValues: [
    {
      title: 'On',
      value: 3
    },
    {
      title: 'Off',
      value: 4,
      isOn: false
    },
    {
      title: 'Charger Only',
      value: 1,
      abbrev: 'Chg'
    },
    {
      title: 'Inverter Only',
      value: 2,
      abbrev: 'Inv'
    }
  ]
}

export const modeMeta = {
  displayName: 'Inverter Mode',
  type: 'multiple',
  possibleValues: [
    {
      title: 'On',
      value: 'on'
    },
    {
      title: 'Off',
      value: 'off',
      isOn: false
    },
    {
      title: 'Charger Only',
      value: 'charger only',
      abbrev: 'Chg'
    },
    {
      title: 'Inverter Only',
      value: 'inverter only',
      abbrev: 'Inv'
    }
  ]
}

export function makePath(
  msg: Message,
  path?: string,
  vebusIsInverterValue?: boolean
) {
  let type

  if (msg.senderName.startsWith('com.victronenergy.battery')) {
    type = 'batteries'
  } else if (msg.senderName.startsWith('com.victronenergy.dcload')) {
    type = 'dcload'
  } else if (msg.senderName.startsWith('com.victronenergy.solarcharger')) {
    type = 'solar'
  } else if (msg.senderName.startsWith('com.victronenergy.charger')) {
    type = 'chargers'
  } else if (msg.senderName.startsWith('com.victronenergy.inverter')) {
    type = 'inverters'
  } else if (msg.senderName.startsWith('com.victronenergy.vebus')) {
    type =
      vebusIsInverterValue === undefined || vebusIsInverterValue === false
        ? 'chargers'
        : 'inverters'
  } else if (msg.senderName.startsWith('com.victronenergy.tank')) {
    type = 'tanks'
  } else if (msg.senderName.startsWith('com.victronenergy.switch')) {
    type = 'switches'
  } else if (
    msg.senderName.startsWith('com.victronenergy.system') ||
    msg.senderName.startsWith('com.victronenergy.settings')
  ) {
    type = msg.venusName
  } else {
    const parts = msg.senderName.split('.')
    if (parts.length > 2) {
      type = parts[2]
    } else {
      debug('no path for %s', msg.senderName)
      return undefined
    }
  }
  return 'electrical.' + type + '.' + (path || '')
}
