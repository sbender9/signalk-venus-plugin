import Debug from 'debug'
import type {
  ServerAPI,
  Delta,
  SourceRef,
  Path,
  Value,
  MetaValue
} from '@signalk/server-api'
import fs from 'node:fs'
import type { Config } from './config.js'

import {
  getMappings,
  getDIMappings,
  getRegExMappings,
  VenusToSignalKMapping,
  PutConversion,
  PutConfirmChange,
  VenusToSignalKRegExMapping
} from './mappings.js'

const debug = Debug('signalk-venus-plugin:venusToDeltas')

export type Message = {
  path: string
  venusName?: string
  instanceName: string
  senderName: string
  topic?: string
  value: Value
  text?: string
  fluidType?: number
  temperatureType?: number
  switchType?: number
}

export type SwitchSettings = Record<string, Record<string, Value>>

/** What the mappings remember between messages. */
export type MappingState = {
  knownPaths: string[]
  knownSenders: string[]
  sentModeMeta: boolean
  lastLat?: Value
  lastLon?: Value
  lastAltitude?: Value
  switchNames: Record<string, Record<string, string>>
  switchSettings: Record<string, SwitchSettings>
}

export type PutRegistrar = (
  path: string,
  m: Message,
  converter: PutConversion | undefined,
  confirmChange: PutConfirmChange | undefined,
  putPath: string | undefined
) => void

type Notification = { state: string; message: string; method?: string[] }

/** A value as text, for messages and for state maps without an entry. */
export function valueText(value: Value | undefined): string {
  return typeof value === 'object' && value !== null
    ? JSON.stringify(value)
    : String(value)
}

function existingNotification(
  app: ServerAPI,
  path: string
): Notification | undefined {
  const existing = app.getSelfPath(path) as { value?: Notification } | undefined
  return existing?.value
}

export class VenusToSignalK {
  private venusToSignalKMapping: Record<string, VenusToSignalKMapping[]> = {}
  private digitalInputsMappings: Record<string, VenusToSignalKMapping[]> = {}
  private regexMappings: VenusToSignalKRegExMapping[] = []
  private unmatchedPaths = new Set<string>()
  private makeTestLog = false
  private logged = new Set<string>()
  private state: MappingState = {
    knownPaths: [],
    knownSenders: [],
    sentModeMeta: false,
    switchNames: {},
    switchSettings: {}
  }

  constructor(
    private app: ServerAPI,
    private options: Partial<Config>,
    private putRegistrar?: PutRegistrar
  ) {
    const state = this.state
    for (const [key, value] of Object.entries(
      getMappings(app, options, state)
    )) {
      this.venusToSignalKMapping[key] = !Array.isArray(value) ? [value] : value
    }
    for (const [key, value] of Object.entries(getDIMappings())) {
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

    if (!this.state.knownSenders.includes(m.senderName)) {
      this.state.knownSenders.push(m.senderName)
    }

    if (this.options.ignoredSenders?.includes(m.senderName)) {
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

    if (this.unmatchedPaths.has(m.path)) {
      return deltas
    }

    let mappings: VenusToSignalKMapping[] | undefined
    if (m.senderName.startsWith('com.victronenergy.digitalinput')) {
      mappings = this.digitalInputsMappings[m.path]
    } else {
      mappings =
        this.venusToSignalKMapping[m.path] ??
        this.regexMappings.find((mapping) => mapping.regex.test(m.path))
          ?.mappings
    }

    if (mappings === undefined || mappings.length === 0) {
      this.unmatchedPaths.add(m.path)
      return deltas
    }

    m.venusName ??= 'venus'

    for (const mapping of mappings) {
      const delta = this.mapMessage(m, mapping, deltas)
      if (delta) {
        deltas.push(delta)
      }
    }

    debug(`produced ${deltas.length} deltas`)
    this.logTestMessage(m, deltas)
    return deltas
  }

  /** Adds any meta delta to `deltas` and returns the value delta, if any. */
  private mapMessage(
    m: Message,
    mapping: VenusToSignalKMapping,
    deltas: Delta[]
  ) {
    if (
      (mapping.requiresInstance ?? true) &&
      (m.instanceName as string | undefined) === undefined
    ) {
      debug(`mapping: skipping: ${m.senderName}`)
      return undefined
    }

    const thePath =
      typeof mapping.path === 'function' ? mapping.path(m) : mapping.path
    if (thePath === undefined) {
      return undefined
    }

    let theValue: Value | undefined = m.value
    if (mapping.conversion && !Array.isArray(theValue) && theValue !== null) {
      theValue = mapping.conversion(m, thePath, false)
    }

    if (Array.isArray(theValue)) {
      // Venus sends an empty array for an unknown value
      theValue = null
    }

    const known = this.state.knownPaths.includes(thePath)
    if (
      !mapping.sendNulls &&
      (theValue === undefined || theValue === null) &&
      !known
    ) {
      debug('mapping: no value')
      return undefined
    }

    if (theValue === undefined) {
      return undefined
    }

    if (!known) {
      this.state.knownPaths.push(thePath)
      const meta = this.metaFor(m, mapping)
      if (meta) {
        deltas.push({
          updates: [{ meta: [{ path: thePath as Path, value: meta }] }]
        })
      }
      this.registerPut(m, mapping, thePath)
    }

    if (this.options.blacklist?.includes(thePath)) {
      return undefined
    }
    return makeDelta(m, thePath, theValue)
  }

  private metaFor(
    m: Message,
    mapping: VenusToSignalKMapping
  ): MetaValue | undefined {
    let meta: MetaValue = {}
    if (mapping.units) {
      meta.units = mapping.units
    }
    const mappingMeta =
      typeof mapping.meta === 'function' ? mapping.meta(m) : mapping.meta
    if (mappingMeta) {
      meta = { ...meta, ...mappingMeta }
    }
    return Object.keys(meta).length > 0 ? meta : undefined
  }

  private registerPut(
    m: Message,
    mapping: VenusToSignalKMapping,
    path: string
  ) {
    const putSupport = mapping.putSupport?.(m)
    if (putSupport && this.putRegistrar) {
      this.putRegistrar(
        path,
        m,
        putSupport.conversion,
        putSupport.confirmChange,
        putSupport.putPath?.(m)
      )
    }
  }

  getKnownPaths() {
    return this.state.knownPaths
  }

  getKnownSenders() {
    return this.state.knownSenders
  }

  hasCustomName(service: string) {
    return servicesWithCustomNames.includes(service)
  }

  private getAlarmDelta(msg: Message) {
    if (msg.senderName.startsWith('com.victronenergy.tank')) {
      return undefined
    }

    let name = msg.path.substring(1).replace(/\//g, '.') // Alarms.LowVoltage
    name = name.substring(name.indexOf('.') + 1) // LowVoltage
    name = name.charAt(0).toLowerCase() + name.substring(1) // lowVoltage

    const path =
      makePath(msg, `${msg.instanceName}.${name}`) ??
      `electrical.venus.${msg.instanceName}.${name}`
    const npath = 'notifications.' + path
    const value = this.convertAlarmToNotification(msg, npath)
    return value ? makeDelta(msg, npath, value) : undefined
  }

  private convertAlarmToNotification(
    m: Message,
    path: string
  ): Notification | undefined {
    const message =
      typeof m.value === 'string' ? m.value : (m.path.split('/')[2] ?? m.path)
    const existing = existingNotification(this.app, path)
    if (m.value === null || Number(m.value) === 0) {
      return existing && existing.state !== 'normal'
        ? { state: 'normal', message }
        : undefined
    }
    return {
      state: Number(m.value) === 1 ? 'warn' : 'alarm',
      message,
      method: alarmMethod(existing)
    }
  }

  private logTestMessage(message: Message, deltas: Delta[]) {
    const key = message.senderName + message.path
    if (this.makeTestLog && !this.logged.has(key)) {
      this.logged.add(key)
      fs.appendFileSync(
        '/tmp/signalk-venus-test.log',
        JSON.stringify({ message, deltas }) + '\n'
      )
    }
  }
}

// A notification cleared to normal carries no method; one the user silenced
// keeps the method they left.
function alarmMethod(existing: Notification | undefined) {
  return Array.isArray(existing?.method) ? existing.method : ['visual', 'sound']
}

export function convertErrorToNotification(
  app: ServerAPI,
  m: Message,
  path: string
): Notification | undefined {
  const existing = existingNotification(app, path)

  if (Number(m.value) === 0) {
    return existing && existing.state !== 'normal'
      ? { state: 'normal', message: 'No Error' }
      : undefined
  }

  const known = chargerErrorServices.some((s) => m.senderName.startsWith(s))
    ? chargerErrorCodeMap[Number(m.value)]
    : undefined
  // Over MQTT a message has no text: never show "undefined".
  const message =
    known ??
    (m.text
      ? `Unknown Error ${valueText(m.value)}: ${m.text}`
      : `Unknown Error ${valueText(m.value)}`)

  return { state: 'alarm', message, method: alarmMethod(existing) }
}

export function percentToRatio(msg: Message) {
  return Number(msg.value) / 100.0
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
  return systemStateMap[Number(msg.value)] ?? valueText(msg.value)
}
export function convertMppOperationMode(msg: Message) {
  return mppOperationModeMap[Number(msg.value)] ?? valueText(msg.value)
}

export function convertState(msg: Message) {
  return (
    stateMaps[senderNamePrefix(msg.senderName)]?.[Number(msg.value)] ??
    valueText(msg.value)
  )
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
  return (
    convertRunningByConditionMap[msg.value as number] || valueText(msg.value)
  )
}

const convertRuuivStatusMap: { [key: number]: string } = {
  0: 'ok',
  1: 'disconnected',
  2: 'short circuited',
  3: 'reverse polarity',
  4: 'unknown'
}

export function convertRuuivStatus(msg: Message) {
  return convertRuuivStatusMap[Number(msg.value)] ?? valueText(msg.value)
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

const veBusModes: Record<number, string> = {
  1: 'charger only',
  2: 'inverter only',
  3: 'on',
  4: 'off'
}

const modeMaps: { [key: string]: { [key: number]: string } } = {
  'com.victronenergy.vebus': veBusModes,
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
  return statePropName[senderNamePrefix(msg.senderName)] ?? 'state'
}

export function convertVeBusModeString(value: Value) {
  const entry = Object.entries(veBusModes).find((entry) => entry[1] === value)
  return entry !== undefined ? Number(entry[0]) : undefined
}

export function convertVeBusMode(value: Value) {
  return veBusModes[Number(value)] ?? 'unknown'
}

export function convertMode(msg: Message) {
  return (
    modeMaps[senderNamePrefix(msg.senderName)]?.[Number(msg.value)] ?? 'unknown'
  )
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
  return fluidTypeMapping[typeId] ?? 'unknown'
}

export function getTemperaturePath(
  m: Message,
  options: Partial<Config>,
  name = 'temperature'
) {
  const mapping = options.temperatureMappings?.find(
    (mapping) => String(mapping.venusId) === m.instanceName
  )
  if (mapping) {
    if (name === 'temperature') {
      return mapping.signalkPath
    }
    const parts = mapping.signalkPath.split('.')
    return parts.slice(0, parts.length - 1).join('.') + `.${name}`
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

function makeDelta(m: Message, path: string, value: Value): Delta {
  return {
    updates: [
      {
        $source: `venus.${m.senderName.replace(/:/g, '')}` as SourceRef,
        values: [{ path: path as Path, value }]
      }
    ]
  }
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
    type = vebusIsInverterValue ? 'inverters' : 'chargers'
  } else if (msg.senderName.startsWith('com.victronenergy.tank')) {
    type = 'tanks'
  } else if (msg.senderName.startsWith('com.victronenergy.switch')) {
    type = 'switches'
  } else if (
    msg.senderName.startsWith('com.victronenergy.system') ||
    msg.senderName.startsWith('com.victronenergy.settings')
  ) {
    type = msg.venusName ?? 'venus'
  } else {
    const parts = msg.senderName.split('.')
    if (parts.length > 2) {
      type = parts[2]
    } else {
      debug('no path for %s', msg.senderName)
      return undefined
    }
  }
  return `electrical.${type}.${path ?? ''}`
}
