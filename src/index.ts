import type {
  ActionHandler,
  ActionResult,
  Delta,
  MetaValue,
  Path,
  Plugin,
  ServerAPI,
  Value
} from '@signalk/server-api'
import { configSchema, withDefaults, type Config } from './config.js'
import { DbusListener } from './dbus-listener.js'
import type { PutConfirmChange, PutConversion } from './mappings.js'
import { VenusMqtt } from './mqtt.js'
import { VenusToSignalK, type Message } from './venusToDeltas.js'

const PLUGIN_ID = 'venus'
const PLUGIN_NAME = 'Victron Venus Plugin'
/** How long Venus gets to report a value written by a PUT. */
const PUT_CONFIRM_MS = 2000

type Primitive = string | number | boolean

const isPrimitive = (v: Value): v is Primitive =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** Venus reports a written 1 as true for a relay, so 1, '1' and true agree. */
function sameValue(current: Value, written: Value) {
  if (current === written) {
    return true
  }
  return (
    isPrimitive(current) &&
    isPrimitive(written) &&
    Number(current) === Number(written)
  )
}

export default function (app: ServerAPI): Plugin {
  let options: Config | undefined
  let venusToSignalK: VenusToSignalK | undefined
  let dbusListener: DbusListener | undefined
  let mqttClient: VenusMqtt | undefined

  const publish = (delta: Delta) => {
    app.handleMessage(PLUGIN_ID, delta)
  }

  function sendMeta(path: string, value: MetaValue) {
    publish({ updates: [{ meta: [{ path: path as Path, value }] }] })
  }

  function storedOptions(): Partial<Config> {
    const settings = app.readPluginOptions() as {
      configuration?: Partial<Config>
    }
    return settings.configuration ?? {}
  }

  function writeToVenus(m: Message, putPath: string | undefined, value: Value) {
    if (mqttClient && m.topic !== undefined) {
      mqttClient.write(m.topic, putPath, value)
    } else {
      dbusListener?.setValue(m.senderName, putPath ?? m.path, value)
    }
  }

  function actionHandler(
    m: Message,
    converter: PutConversion | undefined,
    confirmChange: PutConfirmChange | undefined,
    putPath: string | undefined
  ): ActionHandler {
    return (_context, skpath, input, cb) => {
      const requested = input as Value
      app.debug(
        `setting ${m.senderName} ${putPath ?? m.path} to ${JSON.stringify(requested)}`
      )

      const value = converter ? converter(requested, skpath) : requested
      if (value === undefined) {
        return {
          state: 'COMPLETED',
          statusCode: 400,
          message: `Invalid input value: ${JSON.stringify(requested)}`
        }
      }

      writeToVenus(m, putPath, value)

      setTimeout(() => {
        const current = (
          app.getSelfPath(skpath) as { value?: Value } | undefined
        )?.value
        const confirmed =
          current !== undefined &&
          (confirmChange
            ? confirmChange(current, value)
            : sameValue(current, value))
        const result: ActionResult = confirmed
          ? { state: 'COMPLETED', statusCode: 200 }
          : {
              state: 'COMPLETED',
              statusCode: 502,
              message: 'Did not receive change confirmation'
            }
        cb(result)
      }, PUT_CONFIRM_MS)

      return { state: 'PENDING' }
    }
  }

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    description: 'Victron Venus-SignalK Integration',

    schema: () => {
      const current = options ?? storedOptions()
      const knownPaths = [...(venusToSignalK?.getKnownPaths() ?? [])].sort()
      const knownSenders = [...(venusToSignalK?.getKnownSenders() ?? [])]
      for (const path of current.blacklist ?? []) {
        if (!knownPaths.includes(path)) {
          knownPaths.push(path)
        }
      }
      for (const sender of current.ignoredSenders ?? []) {
        if (!knownSenders.includes(sender)) {
          knownSenders.push(sender)
        }
      }
      return { title: PLUGIN_NAME, ...configSchema(knownPaths, knownSenders) }
    },

    uiSchema: () => ({
      MQTT: { password: { 'ui:widget': 'password' } },
      VRM: { password: { 'ui:widget': 'password' } }
    }),

    stop: () => {
      app.debug('stop')
      dbusListener?.stop()
      dbusListener = undefined
      mqttClient?.stop()
      mqttClient = undefined
    },

    start: (partial: Partial<Config>) => {
      const config = withDefaults(partial)
      options = config

      const toSignalK = new VenusToSignalK(
        app,
        config,
        (path, m, converter, confirm, putPath) => {
          app.registerActionHandler(
            'vessels.self',
            path,
            actionHandler(m, converter, confirm, putPath)
          )
        }
      )
      venusToSignalK = toSignalK

      if (config.relayDisplayName0) {
        sendMeta(config.relayPath0, { displayName: config.relayDisplayName0 })
        sendMeta(config.relayPath0 + '.state', {
          displayName: config.relayDisplayName0
        })
      }
      if (config.relayDisplayName1) {
        sendMeta(config.relayPath1, { displayName: config.relayDisplayName1 })
        sendMeta(config.relayPath1 + '.state', {
          displayName: config.relayDisplayName1
        })
      }

      const toDelta = (m: Message) => toSignalK.toDelta(m)

      if (
        config.installType === 'mqtt' ||
        config.installType === 'mqtts' ||
        config.installType === 'vrm'
      ) {
        mqttClient = new VenusMqtt(app, config, {
          toDelta,
          publish,
          hasCustomName: (service) => toSignalK.hasCustomName(service)
        })
        mqttClient.start()
      } else {
        dbusListener = new DbusListener(
          app,
          (m) => {
            toDelta(m).forEach(publish)
          },
          config.installType === 'remote' ? config.dbusAddress : undefined,
          config
        )
      }
    }
  }

  return plugin
}
