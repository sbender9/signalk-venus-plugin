import type { ServerAPI, Value, MetaValue } from '@signalk/server-api'
import type { Config } from './config.js'
import camelcase from 'camelcase'

import {
  type Message,
  type MappingState,
  makePath,
  celsiusToKelvin,
  percentToRatio,
  ahToCoulomb,
  kWhToJoules,
  convertMppOperationMode,
  getStatePropName,
  convertState,
  convertMode,
  isVEBus,
  convertVeBusMode,
  convertVeBusModeString,
  modeMeta,
  modeNumberMeta,
  getFluidType,
  getTemperaturePath,
  degsToRad,
  convertErrorToNotification,
  convertRuuivStatus,
  convertSource,
  convertRunningByConditionCode,
  convertSystemState,
  mapInputState,
  valueText
} from './venusToDeltas.js'

const hasText = (value: Value): value is string =>
  typeof value === 'string' && value.length > 0

export type PutConversion = (value: Value, path: string) => Value | undefined
export type PutPath = (m: Message) => string
export type PutConfirmChange = (current: Value, requested: Value) => boolean

export type PutSupport = {
  conversion?: PutConversion
  putPath?: PutPath
  confirmChange?: PutConfirmChange
}

// Victron and switch clients read extra meta keys (onColor, order, type, possibleValues).
export type VenusMeta = MetaValue & Record<string, unknown>

export type MappingConversion = (
  m: Message,
  path: string,
  forInverter?: boolean
) => Value | undefined

export type VenusToSignalKMapping = {
  path: ((m: Message) => string | undefined) | string
  requiresInstance?: boolean
  units?: string
  conversion?: MappingConversion
  sendNulls?: boolean
  meta?: VenusMeta | ((m: Message) => VenusMeta | undefined)
  putSupport?: (m: Message) => PutSupport | undefined
}

export type VenusToSignalKMappings = Record<
  string,
  VenusToSignalKMapping | VenusToSignalKMapping[]
>

export type VenusToSignalKRegExMapping = {
  regex: RegExp
  mappings: VenusToSignalKMapping[]
}

// com.victronenergy.motordrive reports under the SignalK propulsion tree,
// not electrical.*, so it gets its own path builder.
const propulsionPath = (m: Message, name: string) =>
  m.senderName.startsWith('com.victronenergy.motordrive')
    ? `propulsion.${m.instanceName}.${name}`
    : undefined

export const getMappings = (
  app: ServerAPI,
  options: Partial<Config>,
  state: MappingState
): VenusToSignalKMappings => {
  const mappings: VenusToSignalKMappings = {
    '/CustomName': [
      {
        path: (m) => {
          return hasText(m.value)
            ? m.senderName.startsWith('com.victronenergy.temperature')
              ? getTemperaturePath(m, options, 'name')
              : makePath(m, `${m.instanceName}.name`)
            : undefined
        }
      },
      {
        path: (m) => {
          if (m.senderName.startsWith('com.victronenergy.vebus')) {
            return hasText(m.value)
              ? makePath(m, `${m.instanceName}.name`, true)
              : undefined
          }
          return undefined
        }
      }
    ],
    '/Count': {
      path: (m) => {
        return m.senderName.startsWith('com.victronenergy.pulsemeter')
          ? makePath(m, `${m.instanceName}.count`)
          : undefined
      }
    },
    '/Aggregate': {
      path: (m) => {
        return m.senderName.startsWith('com.victronenergy.pulsemeter')
          ? makePath(m, `${m.instanceName}.aggregate`)
          : undefined
      },
      units: 'm3'
    },
    '/Settings/SystemSetup/SystemName': {
      path: (m) => {
        return makePath(m, `name`)
      },
      requiresInstance: false
    },
    '/Dc/0/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.voltage`)
      },
      units: 'V'
    },
    '/Dc/1/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}-second.voltage`)
      },
      units: 'V'
    },
    '/Dc/2/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}-third.voltage`)
      },
      units: 'V'
    },
    '/Dc/In/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.input.voltage`)
      },
      units: 'V'
    },
    '/Dc/0/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.current`)
      },
      units: 'A'
    },
    '/Dc/1/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}-second.current`)
      },
      units: 'A'
    },
    '/Dc/2/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}-third.current`)
      },
      units: 'A'
    },
    '/Dc/In/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.input.current`)
      },
      units: 'A'
    },
    '/Dc/0/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.power`)
      },
      units: 'W'
    },
    '/Dc/1/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}-second.power`)
      },
      units: 'W'
    },
    '/Dc/2/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}-third.power`)
      },
      units: 'W'
    },
    '/Dc/In/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.input.power`)
      },
      units: 'W'
    },
    '/Dc/0/Temperature': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.temperature`)
      },
      conversion: celsiusToKelvin,
      units: 'K'
    },
    '/Motor/RPM': {
      path: (m) => propulsionPath(m, 'revolutions'),
      conversion: (m: Message) => Number(m.value) / 60,
      units: 'Hz'
    },
    '/Motor/Temperature': {
      path: (m) => propulsionPath(m, 'temperature'),
      conversion: celsiusToKelvin,
      units: 'K'
    },
    '/Controller/Temperature': {
      path: (m) => propulsionPath(m, 'controllerTemperature'),
      conversion: celsiusToKelvin,
      units: 'K'
    },
    // newton metres, as shown on the Cerbo GX boat page
    '/Motor/Torque': {
      path: (m) => propulsionPath(m, 'torque'),
      units: 'Nm'
    },
    // raw direction code (0 = neutral, 1 and 2 = the two drive directions)
    '/Motor/Direction': {
      path: (m) => propulsionPath(m, 'direction')
    },
    '/Dc/0/MidVoltageDeviation': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.midVoltageDeviation`)
      },
      units: 'V'
    },
    '/Dc/0/MidVoltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.midVoltage`)
      },
      units: 'V'
    },
    '/Dc/Charger/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.power`)
      },
      units: 'W'
    },
    '/Soc': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.capacity.stateOfCharge`)
      },
      conversion: percentToRatio,
      units: 'ratio'
    },
    '/Soh': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.capacity.stateOfHealth`)
      },
      conversion: percentToRatio,
      units: 'ratio'
    },
    '/TimeToGo': {
      path: (m) =>
        `electrical.batteries.${m.instanceName}.capacity.timeRemaining`,
      sendNulls: true
    },
    '/ConsumedAmphours': {
      path: (m) =>
        `electrical.batteries.${m.instanceName}.capacity.consumedCharge`,
      conversion: ahToCoulomb,
      units: 'C'
    },
    '/History/LastDischarge': {
      path: (m) =>
        `electrical.batteries.${m.instanceName}.capacity.dischargeSinceFull`,
      conversion: ahToCoulomb
    },
    '/History/TotalAhDrawn': {
      path: (m) => `electrical.batteries.${m.instanceName}.lifetimeDischarge`,
      conversion: ahToCoulomb
    },
    '/History/DischargedEnergy': {
      path: (m) =>
        `electrical.batteries.${m.instanceName}.capacity.dischargedEnergy`,
      conversion: ahToCoulomb,
      units: 'C'
    },
    '/Pv/I': {
      path: (m) => `electrical.solar.${m.instanceName}.panelCurrent`,
      units: 'A'
    },
    '/Pv/V': {
      path: (m) => `electrical.solar.${m.instanceName}.panelVoltage`,
      units: 'V'
    },
    '/Yield/Power': {
      path: (m) => `electrical.solar.${m.instanceName}.panelPower`,
      units: 'W'
    },
    '/Yield/System': {
      path: (m) => `electrical.solar.${m.instanceName}.systemYield`,
      conversion: kWhToJoules,
      units: 'J'
    },
    '/History/Daily/0/Yield': {
      path: (m) => `electrical.solar.${m.instanceName}.yieldToday`,
      conversion: kWhToJoules,
      units: 'J'
    },
    '/History/Daily/1/Yield': {
      path: (m) => `electrical.solar.${m.instanceName}.yieldYesterday`,
      conversion: kWhToJoules,
      units: 'J'
    },
    '/Load/State': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.loadState`)
      }
    },
    '/MppOperationMode': [
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.operationMode`)
        },
        conversion: convertMppOperationMode
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.operationModeNumber`)
        }
      }
    ],
    '/Leds/Temperature': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.temperature`)
      },
      meta: {
        displayName: 'Temperature',
        onColor: 'bad',
        order: 1
      }
    },
    '/Leds/LowBattery': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.lowBattery`)
      },
      meta: {
        displayName: 'Low Battery',
        onColor: 'bad',
        order: 2
      }
    },
    '/Leds/Overload': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.overload`)
      },
      meta: {
        displayName: 'Overload',
        onColor: 'bad',
        order: 3
      }
    },
    '/Leds/Inverter': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.inverter`)
      },
      meta: {
        displayName: 'Inverter',
        order: 4
      }
    },
    '/Leds/Float': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.float`)
      },
      meta: {
        displayName: 'Float',
        order: 5
      }
    },
    '/Leds/Bulk': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.bulk`)
      },
      meta: {
        displayName: 'Bulk',
        order: 6
      }
    },
    '/Leds/Absorption': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.absorption`)
      },
      meta: {
        displayName: 'Absorption',
        order: 7
      }
    },
    '/Leds/Mains': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.leds.mains`)
      },
      meta: {
        displayName: 'Mains',
        order: 8
      }
    },
    '/State': [
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.${getStatePropName(m)}`)
        },
        conversion: convertState
      },
      {
        path: (m) => {
          const propName = getStatePropName(m)
          if (propName) {
            return makePath(m, `${m.instanceName}.${propName}Number`)
          }
        }
      },

      // this is so that we put out a inverter.inverterMode value for vebus types
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.inverterMode`, true)
        },
        conversion: (msg) => {
          return isVEBus(msg) ? convertState(msg) : null
        }
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.inverterModeNumber`, true)
        },
        conversion: (msg) => {
          return isVEBus(msg) ? msg.value : null
        }
      }
    ],
    '/Devices/0/ExtendStatus/PreferRenewableEnergy': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.preferRenewableEnergy`, true)
      }
    },
    '/Devices/0/ExtendStatus/PreferRenewableEnergyActive': {
      path: (m) => {
        return makePath(
          m,
          `${m.instanceName}.preferRenewableEnergyActive`,
          true
        )
      }
    },
    'Devices/0/ExtendStatus/SustainMode': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.sustainMode`, true)
      }
    },
    '/Mode': [
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.mode`)
        },
        conversion: convertMode,
        putSupport: (m: Message) => {
          if (m.senderName.startsWith('com.victronenergy.vebus')) {
            return {
              conversion: convertVeBusModeString,
              confirmChange: (current: Value, requested: Value) => {
                return convertVeBusMode(requested) === current
              }
            }
          }
        },
        meta: (m: Message) => {
          if (m.senderName.startsWith('com.victronenergy.vebus')) {
            return modeMeta
          }
        }
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.modeNumber`)
        },
        putSupport: (_m) => {
          return {}
        },
        meta: (m: Message) => {
          if (m.senderName.startsWith('com.victronenergy.vebus')) {
            return modeNumberMeta
          }
        }
      },
      {
        path: (m) => {
          return m.senderName.startsWith('com.victronenergy.solarcharger')
            ? makePath(m, `${m.instanceName}.modeSwitch.state`)
            : undefined
        },
        conversion: (m) => {
          return m.value === 1 ? 1 : 0
        },
        putSupport: (_m) => {
          return {
            conversion: (value: Value) => {
              return value === 1 || value === 'on' ? 1 : 0
            }
          }
        },
        meta: {
          displayName: 'Solar Enabled'
        }
      }
    ],
    '/ErrorCode': {
      path: (m) => {
        const path = makePath(m, `${m.instanceName}.error`)
        return path === undefined ? undefined : `notifications.${path}`
      },
      conversion: (m, path) => convertErrorToNotification(app, m, path)
    },
    '/Capacity': {
      path: (m) => {
        return typeof m.fluidType === 'undefined'
          ? undefined
          : 'tanks.' + getFluidType(m.fluidType) + `.${m.instanceName}.capacity`
      }
    },
    '/Remaining': {
      path: (m) => {
        return typeof m.fluidType === 'undefined'
          ? undefined
          : 'tanks.' +
              getFluidType(m.fluidType) +
              `.${m.instanceName}.remaining`
      },
      units: 'm3'
    },
    '/Level': {
      path: (m) => {
        return typeof m.fluidType === 'undefined'
          ? undefined
          : 'tanks.' +
              getFluidType(m.fluidType) +
              `.${m.instanceName}.currentLevel`
      },
      conversion: percentToRatio,
      units: 'ratio'
    },
    '/Temperature': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options)
      },
      conversion: celsiusToKelvin,
      units: 'K'
    },
    '/Humidity': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options, 'humidity')
      },
      conversion: percentToRatio,
      units: 'ratio'
    },
    '/Pressure': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options, 'pressure')
      },
      conversion: (msg) => {
        return Number(msg.value) * 100 // hPa -> Pa
      },
      units: 'Pa'
    },
    '/AccelX': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options, 'accelerationX')
      },
      units: 'g'
    },
    '/AccelY': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options, 'accelerationY')
      },
      units: 'g'
    },
    '/AccelZ': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options, 'accelerationZ')
      },
      units: 'g'
    },
    '/BatteryVoltage': {
      path: (m) => {
        return typeof m.temperatureType === 'undefined'
          ? undefined
          : getTemperaturePath(m, options, 'voltage')
      },
      units: 'V'
    },
    '/Status': [
      {
        path: (m) => {
          return typeof m.temperatureType === 'undefined'
            ? undefined
            : getTemperaturePath(m, options, 'status')
        },
        conversion: convertRuuivStatus
      },
      {
        path: (m) => {
          return typeof m.temperatureType === 'undefined'
            ? undefined
            : getTemperaturePath(m, options, 'statusNumber')
        }
      }
    ],
    '/Ac/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.current`, true)
      },
      units: 'A'
    },
    '/Ac/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.power`, true)
      },
      units: 'W'
    },
    '/Ac/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/Energy/Forward': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.energy.forward`, true)
      }
    },
    '/Ac/Energy/Reverse': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.energy.reverse`, true)
      }
    },

    '/Ac/L1/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l1.current`, true)
      },
      units: 'A'
    },
    '/Ac/L1/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l1.power`, true)
      },
      units: 'W'
    },
    '/Ac/L1/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l1.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/L1/Energy/Forward': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l1.energy.forward`, true)
      }
    },
    '/Ac/L1/Energy/Reverse': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l1.energy.reverse`, true)
      }
    },

    '/Ac/L3/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l3.current`, true)
      },
      units: 'A'
    },
    '/Ac/L3/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l3.power`, true)
      },
      units: 'W'
    },
    '/Ac/L3/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l3.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/L3/Energy/Forward': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l3.energy.forward`, true)
      }
    },
    '/Ac/L3/Energy/Reverse': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l3.energy.reverse`, true)
      }
    },

    '/Ac/L2/Current': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l2.current`, true)
      },
      units: 'A'
    },
    '/Ac/L2/Power': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l2.power`, true)
      },
      units: 'W'
    },
    '/Ac/L2/Voltage': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l2.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/L2/Energy/Forward': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l2.energy.forward`, true)
      }
    },
    '/Ac/L2/Energy/Reverse': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.l2.energy.reverse`, true)
      }
    },

    '/Ac/ActiveIn/Source': [
      {
        path: (m) => {
          return `electrical.${m.venusName}.acSource`
        },
        conversion: convertSource,
        requiresInstance: false,
        meta: {
          description:
            'Active AC input of the Victron system: grid, genset (generator), shore (shore power), battery when inverting, or unknown.'
        }
      },
      {
        path: (m) => {
          return `electrical.${m.venusName}.acSourceNumber`
        },
        requiresInstance: false
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.acin.acSource`, true)
        },
        conversion: convertSource
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.acin.acSourceNumber`, true)
        }
      }
    ],
    '/Ac/ActiveIn/CurrentLimit': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.currentLimit`, true)
      },
      units: 'A',
      putSupport: (_m) => {
        return {}
      }
    },
    '/Ac/In/L1/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.1.current`, true)
      },
      units: 'A'
    },
    '/Ac/In/L2/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.2.current`, true)
      },
      units: 'A'
    },
    '/Ac/In/1/CurrentLimit': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.1.currentLimit`, true)
      },
      units: 'A',
      putSupport: (_m) => {
        return {}
      }
    },
    '/Ac/In/2/CurrentLimit': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.2.currentLimit`, true)
      },
      units: 'A',
      putSupport: (_m) => {
        return {}
      }
    },
    '/Ac/State/IgnoreAcIn1': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acState.ignoreAcIn1.state`, true)
      },
      putSupport: (_m) => {
        return {
          putPath: (_m: Message) => '/Ac/Control/IgnoreAcIn1'
        }
      }
    },
    '/Ac/State/AcIn1Available': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acState.acIn1Available`, true)
      }
    },
    '/Ac/ActiveIn/L1/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.current`, true)
      },
      units: 'A'
    },
    '/Ac/ActiveIn/L1/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.power`, true)
      },
      units: 'W'
    },
    '/Ac/ActiveIn/L1/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/ActiveIn/L1/F': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin.frequency`, true)
      },
      units: 'Hz'
    },
    '/Ac/ActiveIn/L2/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin2.current`, true)
      },
      units: 'A'
    },
    '/Ac/ActiveIn/L2/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin2.power`, true)
      },
      units: 'W'
    },
    '/Ac/ActiveIn/L2/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin2.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/ActiveIn/L3/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin3.current`, true)
      },
      units: 'A'
    },
    '/Ac/ActiveIn/L3/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin3.power`, true)
      },
      units: 'W'
    },
    '/Ac/ActiveIn/L3/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acin3.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/Out/L1/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout.current`, true)
      },
      units: 'A'
    },
    '/Ac/Out/L1/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout.power`, true)
      },
      units: 'W'
    },
    '/Ac/Out/L1/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/Out/L1/F': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout.frequency`, true)
      },
      units: 'Hz'
    },
    '/Ac/Out/L2/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout2.current`, true)
      },
      units: 'A'
    },
    '/Ac/Out/L2/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout2.power`, true)
      },
      units: 'W'
    },
    '/Ac/Out/L2/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout2.voltage`, true)
      },
      units: 'V'
    },
    '/Ac/Out/L3/I': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout3.current`, true)
      },
      units: 'A'
    },
    '/Ac/Out/L3/P': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout3.power`, true)
      },
      units: 'W'
    },
    '/Ac/Out/L3/V': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.acout3.voltage`, true)
      },
      units: 'V'
    },
    '/Relay/0/State': {
      path: (m) => {
        if (m.senderName.startsWith('com.victronenergy.system')) {
          return (
            (options.relayPath0 || 'electrical.switches.venus-0') + '.state'
          )
        } else {
          return makePath(m, `${m.instanceName}.relay.state`, true)
        }
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true || value === 'on' ? 1 : 0
          }
        }
      },
      requiresInstance: false
    },
    '/Relay/1/State': {
      path: (options.relayPath1 || 'electrical.switches.venus-1') + '.state',
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true || value === 'on' ? 1 : 0
          }
        }
      },
      requiresInstance: false
    },
    '/Dc/System/Power': {
      path: (m) => {
        return `electrical.${m.venusName}.dcPower`
      },
      requiresInstance: false,
      units: 'W'
    },
    '/Dc/Vebus/Power': {
      path: (m) => {
        return `electrical.${m.venusName}.vebusDcPower`
      },
      requiresInstance: false,
      units: 'W'
    },
    '/Dc/Pv/Current': {
      path: (m) => {
        return `electrical.${m.venusName}.totalPanelCurrent`
      },
      requiresInstance: false,
      units: 'A'
    },
    '/Dc/Pv/Power': {
      path: (m) => {
        return `electrical.${m.venusName}.totalPanelPower`
      },
      requiresInstance: false,
      units: 'W',
      meta: {
        description:
          'Total power produced by all solar chargers of the Victron system.'
      }
    },
    '/Course': {
      path: 'navigation.courseOverGroundTrue',
      requiresInstance: false,
      conversion: degsToRad
    },
    '/Speed': {
      path: (m) => {
        if (m.senderName.startsWith('com.victronenergy.gps')) {
          return 'navigation.speedOverGround'
        } else {
          return makePath(m, `${m.instanceName}.speed`)
        }
      },
      requiresInstance: false
    },
    '/Position/Latitude': {
      path: 'navigation.position',
      requiresInstance: false,
      conversion: (msg) => {
        state.lastLat = msg.value
        if (
          state.lastLon &&
          (options.usePosition === undefined || options.usePosition)
        ) {
          return {
            latitude: state.lastLat,
            longitude: state.lastLon,
            altitude: state.lastAltitude
          }
        }
      }
    },
    '/Position/Longitude': {
      path: 'navigation.position',
      requiresInstance: false,
      conversion: (msg) => {
        state.lastLon = msg.value
        if (
          state.lastLat &&
          (options.usePosition === undefined || options.usePosition)
        ) {
          return {
            latitude: state.lastLat,
            longitude: state.lastLon,
            altitude: state.lastAltitude
          }
        }
      }
    },
    '/Altitude': {
      path: 'navigation.position',
      requiresInstance: false,
      conversion: (msg) => {
        state.lastAltitude = msg.value
        if (
          state.lastLat &&
          state.lastLon &&
          (options.usePosition === undefined || options.usePosition)
        ) {
          return {
            latitude: state.lastLat,
            longitude: state.lastLon,
            altitude: state.lastAltitude
          }
        }
      }
    },
    '/ExternalTemperature': {
      path: 'environment.outside.temperature',
      requiresInstance: false,
      conversion: celsiusToKelvin,
      units: 'K'
    },
    '/WindSpeed': {
      path: 'environment.wind.speedApparent',
      requiresInstance: false
    },
    '/SystemState/State': [
      {
        path: (m) => {
          return `electrical.${m.venusName}.state`
        },
        conversion: convertSystemState,
        requiresInstance: false,
        meta: {
          description:
            'State of the Victron system, such as bulk, absorption, float, inverting or battery sustain.'
        }
      },
      {
        path: (m) => {
          return `electrical.${m.venusName}.stateNumber`
        },
        requiresInstance: false
      }
    ],
    '/FieldDrive': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.fieldDrive`)
      },
      conversion: percentToRatio,
      units: 'ratio'
    },

    '/Engine/Speed': [
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.engineSpeed`)
        },
        units: 'rpm'
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.engineSpeedHz`)
        },
        conversion: (msg) => {
          return Number(msg.value) * 0.016666666666667
        },
        units: 'Hz'
      }
    ],

    '/Bms/AllowToCharge': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.allowToCharge`)
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      }
    },
    '/Bms/AllowToDischarge': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.allowToDischarge`)
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      }
    },
    '/Bms/BmsExpected': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.expected`)
      }
    },
    '/Bms/BmsType': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.type`)
      }
    },
    '/Bms/Error': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.error`)
      }
    },
    '/Bms/PreAlarm': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.preAlarm`)
      }
    },
    '/Bms/AllowToChargeRate': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.allowToChargeRate`)
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      }
    },
    '/Io/AllowToCharge': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.allowToCharge`)
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      }
    },
    '/Io/AllowToDischarge': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.allowToDischarge`)
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      }
    },
    '/Io/ExternalRelay': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.externalRelay`)
      }
    },
    '/Balancing': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.bms.balancing`)
      }
    },
    '/RunningByConditionCode': [
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.runningByCondition`)
        },
        conversion: convertRunningByConditionCode
      },
      {
        path: (m) => {
          return makePath(m, `${m.instanceName}.runningByConditionCode`)
        }
      }
    ],
    '/Runtime': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.runtime`)
      },
      units: 's'
    },
    '/TodayRuntime': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.todayRuntime`)
      },
      units: 's'
    },
    '/ManualStart': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.manualStart`)
      },
      conversion: (msg) => {
        return Number(msg.value) === 1
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      },
      units: 'bool'
    },
    '/ManualStartTimer': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.manualStartTimer`)
      },
      putSupport: (_m) => {
        return {}
      },
      units: 's'
    },
    '/QuietHours': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.quietHours`)
      },
      conversion: (msg) => {
        return Number(msg.value) === 1
      },
      units: 'bool'
    },
    '/AutoStartEnabled': {
      path: (m) => {
        return makePath(m, `${m.instanceName}.autoStartEnabled`)
      },
      conversion: (msg) => {
        return Number(msg.value) === 1
      },
      putSupport: (_m) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true ? 1 : 0
          }
        }
      },
      units: 'bool'
    }
    /*
    '/SwitchableOutput/0/State': getSwitchStateMapping(app, state, 0),
    '/SwitchableOutput/1/State': getSwitchStateMapping(app, state, 1),
    '/SwitchableOutput/2/State': getSwitchStateMapping(app, state, 2),
    '/SwitchableOutput/3/State': getSwitchStateMapping(app, state, 3),
    '/SwitchableOutput/0/Dimming': getSwitchDimmingMapping(app, state, 0),
    '/SwitchableOutput/1/Dimming': getSwitchDimmingMapping(app, state, 1),
    '/SwitchableOutput/2/Dimming': getSwitchDimmingMapping(app, state, 2),
    '/SwitchableOutput/3/Dimming': getSwitchDimmingMapping(app, state, 3),
    '/SwitchableOutput/0/Settings/CustomName': getSwitchCustomNameMapping(
      app,
      state,
      0
    ),
    '/SwitchableOutput/1/Settings/CustomName': getSwitchCustomNameMapping(
      app,
      state,
      1
    ),
    '/SwitchableOutput/2/Settings/CustomName': getSwitchCustomNameMapping(
      app,
      state,
      2
    ),
    '/SwitchableOutput/3/Settings/CustomName': getSwitchCustomNameMapping(
      app,
      state,
      3
    ),
    '/SwitchableOutput/0/Name': getSwitchNameMapping(app, state, 0),
    '/SwitchableOutput/1/Name': getSwitchNameMapping(app, state, 1),
    '/SwitchableOutput/2/Name': getSwitchNameMapping(app, state, 2),
    '/SwitchableOutput/3/Name': getSwitchNameMapping(app, state, 3)
    */

    /*
  '/SystemState/BatteryLife': {
    path: m => {
      return `electrical.${m.venusName}.batteryLife`
    },
    requiresInstance: false
  },
  '/SystemState/ChargeDisabled': {
    path: m => {
      return `electrical.${m.venusName}.chargeDisabled`
    },
    requiresInstance: false
  },
  '/SystemState/DischargeDisabled': {
    path: m => {
      return `electrical.${m.venusName}.dischargeDisabled`
    },
    requiresInstance: false
  },
  '/SystemState/LowSoc': {
    path: m => {
      return `electrical.${m.venusName}.lowSoc`
    },
    requiresInstance: false
  },
  '/SystemState/SlowCharge': {
    path: m => {
      return `electrical.${m.venusName}.slowCharge`
    },
    requiresInstance: false
  },
  '/SystemState/UserChargeLimited': {
    path: m => {
      return `electrical.${m.venusName}.userChargeLimited`
    },
    requiresInstance: false
  },
  '/SystemState/UserDischargeLimited': {
    path: m => {
      return `electrical.${m.venusName}.userDischargeLimited`
    },
    requiresInstance: false
    },
    */
  }

  return mappings
}

export const getDIMappings = (): VenusToSignalKMappings => {
  return {
    '/Count': {
      path: (m) => {
        return `electrical.venus-input.${m.instanceName}.count`
      }
    },
    '/State': [
      {
        path: (m) => {
          return `electrical.venus-input.${m.instanceName}.state`
        },
        conversion: mapInputState
      },
      {
        path: (m) => {
          return `electrical.venus-input.${m.instanceName}.stateNumber`
        }
      }
    ],
    '/InputState': {
      path: (m) => {
        return `electrical.venus-input.${m.instanceName}.inputState`
      }
    },
    '/ProductName': {
      path: (m) => {
        return `electrical.venus-input.${m.instanceName}.productName`
      }
    },
    '/Connected': {
      path: (m) => {
        return `electrical.venus-input.${m.instanceName}.connected`
      }
    },
    '/Type': {
      path: (m) => {
        return `electrical.venus-input.${m.instanceName}.type`
      }
    },
    '/CustomName': {
      path: (m) => {
        return `electrical.venus-input.${m.instanceName}.customName`
      }
    }
  }
}

export const getRegExMappings = (
  app: ServerAPI,
  options: Partial<Config>,
  state: MappingState
): VenusToSignalKRegExMapping[] => {
  return [
    {
      regex: /^\/SwitchableOutput\/([^/]+)\/State$/,
      mappings: getSwitchStateMapping(app, state)
    },
    {
      regex: /^\/SwitchableOutput\/([^/]+)\/Dimming$/,
      mappings: getSwitchDimmingMapping(app, state)
    },
    {
      regex: /^\/SwitchableOutput\/([^/]+)\/Name$/,
      mappings: getSwitchNameMapping(app, state)
    },
    {
      regex: /^\/SwitchableOutput\/([^/]+)\/Settings\/(.*)$/,
      mappings: getSwitchSettingsMapping(app, state)
    }
  ]
}

const getSwitchChannelIndex = (m: Message): string => {
  return m.path.split('/')[2] ?? ''
}

const getSwitchNameMapping = (_app: ServerAPI, state: MappingState) => {
  return [
    {
      units: 'string',
      path: (m: Message) => {
        const names = (state.switchNames[m.senderName] ??= {})
        names[getSwitchChannelIndex(m)] ??= valueText(m.value)
        return undefined
      }
    }
  ]
}

const getSwitchSettingsMapping = (app: ServerAPI, state: MappingState) => {
  return [
    {
      units: 'string',
      path: (m: Message) => {
        const parts = m.path.split('/')
        const index = parts[2] ?? ''
        const setting = parts[4] ?? ''
        const channels = (state.switchSettings[m.senderName] ??= {})
        const settings = (channels[index] ??= {})
        const prevState = JSON.stringify(settings)

        settings[setting] = m.value

        const path = makeSwitchPath(
          app,
          state,
          m,
          m.switchType !== 2 ? 'switchValue' : 'dimmingLevel'
        )

        // a changed setting changes the meta, which is sent again for a path not yet known
        if (path && prevState !== JSON.stringify(settings)) {
          state.knownPaths = state.knownPaths.filter((item) => item !== path)
        }

        return undefined
      }
    }
  ]
}

const switchSettings = (state: MappingState, m: Message) =>
  state.switchSettings[m.senderName]?.[getSwitchChannelIndex(m)]

const switchDisplayName = (state: MappingState, m: Message) => {
  const name = state.switchNames[m.senderName]?.[getSwitchChannelIndex(m)]
  const customName = switchSettings(state, m)?.CustomName
  if (typeof customName !== 'string') {
    return undefined
  }
  return customName.length > 0 ? customName : name
}

const makeSwitchPath = (
  _app: ServerAPI,
  state: MappingState,
  m: Message,
  prop: string
) => {
  const displayName = switchDisplayName(state, m)
  if (displayName === undefined) {
    return undefined
  }
  const bankName = m.senderName.startsWith('com.victronenergy.system')
    ? 'gx'
    : m.instanceName
  return `electrical.switches.${bankName}.${camelcase(displayName)}.${prop}`
}

const getSwitchMeta = (
  _app: ServerAPI,
  state: MappingState,
  m: Message
): VenusMeta | undefined => {
  const displayName = switchDisplayName(state, m)
  return displayName === undefined ? undefined : { displayName }
}

type PossibleValue = { title: string; value: number }

const getDimmingSwitchMeta = (
  app: ServerAPI,
  state: MappingState,
  m: Message
) => {
  const settings = switchSettings(state, m) ?? {}
  const meta: VenusMeta = getSwitchMeta(app, state, m) ?? {}
  const min = Number(settings.DimmingMin)
  const max = Number(settings.DimmingMax)
  const step = Number(settings.StepSize)

  if (m.switchType === 8 || m.switchType === 7) {
    // Numeric input box or basic slider
    meta.rangeMin = settings.DimmingMin
    meta.rangeMax = settings.DimmingMax
    meta.stepSize = settings.StepSize
    meta.units = typeof settings.Unit === 'string' ? settings.Unit : undefined
    meta.type = 'multiple'
    const possibleValues: PossibleValue[] = []
    if (step > 0) {
      for (let i = min; i <= max; i += step) {
        possibleValues.push({ title: i.toString(), value: i })
      }
    }
    meta.possibleValues = possibleValues
  } else if (m.switchType === 4) {
    // stepped switch
    const possibleValues: PossibleValue[] = [{ title: 'Off', value: 0 }]
    for (let i = 1; i <= max; i++) {
      possibleValues.push({ title: i.toString(), value: i })
    }
    meta.type = 'multiple'
    meta.possibleValues = possibleValues
  } else if (m.switchType === 6 && Array.isArray(settings.Labels)) {
    // drop down
    meta.type = 'multiple'
    meta.possibleValues = (settings.Labels as Value[]).map((label, value) => ({
      title: valueText(label),
      value
    }))
  }

  return Object.keys(meta).length > 0 ? meta : undefined
}

const getSwitchStateMapping = (app: ServerAPI, state: MappingState) => {
  return [
    {
      units: 'bool',
      path: (m: Message) => {
        return makeSwitchPath(app, state, m, 'state')
      },
      conversion: (msg: Message) => {
        return Number(msg.value) === 1
      },
      meta: (m: Message) => getSwitchMeta(app, state, m),
      putSupport: (m: Message) => {
        return {
          conversion: (value: Value) => {
            return value === 1 || value === true || value === 'on' ? 1 : 0
          },
          confirmChange: (current: Value, requested: Value) => {
            // a momentary switch is back off before it can be confirmed
            return m.switchType === 0 || current === (requested === 1)
          }
        }
      }
    }
  ]
}

const getSwitchDimmingMapping = (app: ServerAPI, state: MappingState) => {
  return [
    {
      units: 'ratio',
      path: (m: Message) => {
        return m.switchType === 2
          ? makeSwitchPath(app, state, m, 'dimmingLevel')
          : undefined
      },
      conversion: (msg: Message) => {
        return Number(msg.value) / 100
      },
      meta: (m: Message) => {
        return m.switchType === 2 ? getSwitchMeta(app, state, m) : undefined
      },
      putSupport: (_m: Message) => {
        return {
          conversion: (value: Value) => {
            return Math.round(Number(value) * 100)
          },
          confirmChange: (current: Value, requested: Value) => {
            return current === Number(requested) / 100
          }
        }
      }
    },
    {
      path: (m: Message) => {
        return m.switchType !== 2
          ? makeSwitchPath(app, state, m, 'switchValue')
          : undefined
      },
      meta: (m: Message) => {
        return m.switchType !== 2
          ? getDimmingSwitchMeta(app, state, m)
          : undefined
      },
      putSupport: (_m: Message) => {
        return {}
      }
    }
  ]
}
