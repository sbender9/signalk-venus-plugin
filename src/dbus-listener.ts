import dbus, { type Bus, type DbusMessage, type Variant } from 'dbus-native'
import camelcase from 'camelcase'
import type { ServerAPI, Value } from '@signalk/server-api'
import type { Message } from './venusToDeltas.js'
import type { Config } from './config.js'

const BUS_ITEM = 'com.victronenergy.BusItem'
/** Services without /DeviceInstance (settings, the VRM logger, ...) still need one. */
const FALLBACK_DEVICE_INSTANCE = 99
const RECONNECT_DELAY_MS = 5000

type Service = {
  name: string
  deviceInstance?: number | string
  customName?: string
  fluidType?: number
  temperatureType?: number
  switchType?: number
}

type ChangedItem = { path: string; value?: Value; text?: string }

/** The value inside a D-Bus variant. */
function variantValue(variant: unknown): Value {
  return (variant as Variant)[1][0] as Value
}

/** An a{sv} dictionary as [key, variant] pairs. */
function dictEntries(dict: unknown): Array<[string, unknown]> {
  return Array.isArray(dict) ? (dict as Array<[string, unknown]>) : []
}

function errorText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

export class DbusListener {
  private bus: Bus | null = null
  private services: Record<string, Service> = {}
  private pollingTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private readonly pollInterval: number

  constructor(
    private readonly app: ServerAPI,
    private readonly messageCallback: (m: Message) => void,
    private readonly address: string | undefined,
    private readonly options: Config
  ) {
    this.pollInterval = options.pollInterval
    this.connect()
  }

  private connect() {
    const msg = `connecting to ${this.address ?? 'local bus'}`
    this.app.setPluginStatus(msg)
    this.app.debug(msg)

    const bus = this.address
      ? dbus.createClient({
          busAddress: this.address,
          authMethods: ['ANONYMOUS']
        })
      : process.env.DBUS_SESSION_BUS_ADDRESS
        ? dbus.sessionBus()
        : dbus.systemBus()
    this.bus = bus

    bus.listNames((_err, names) => {
      for (const name of names) {
        if (name.startsWith('com.victronenergy')) {
          bus.getNameOwner(name, (_err, owner) => {
            this.initService(owner, name)
          })
        }
      }
    })

    bus.connection.on('connect', () => {
      this.app.setPluginStatus(`Connected to ${this.address ?? 'session bus'}`)
      if (this.pollInterval > 0) {
        this.pollingTimer = setInterval(() => {
          this.pollDbus()
        }, this.pollInterval * 1000)
      }
    })
    bus.connection.on('message', (m: DbusMessage) => {
      this.signalReceive(m)
    })
    bus.connection.on('error', (err: unknown) => {
      this.connectionLost(err)
    })
    bus.connection.on('end', () => {
      this.connectionLost(undefined)
    })

    const ignore = () => undefined
    bus.addMatch(
      `type='signal',interface='${BUS_ITEM}',member='PropertiesChanged'`,
      ignore
    )
    bus.addMatch(
      `type='signal',interface='${BUS_ITEM}',member='ItemsChanged'`,
      ignore
    )
    bus.addMatch("type='signal',member='NameOwnerChanged'", ignore)
  }

  stop() {
    this.clearPolling()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.bus = null
    this.services = {}
    this.app.setPluginStatus('D-Bus connection stopped')
  }

  private clearPolling() {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer)
      this.pollingTimer = null
    }
  }

  private connectionLost(err: unknown) {
    const msg = `no connection to D-Bus ${err === undefined ? '' : errorText(err)}`
    this.app.setPluginError(msg)
    this.app.error(msg)
    this.clearPolling()
    this.bus = null
    this.services = {}
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.app.setPluginStatus('retrying D-Bus connection')
      this.app.error('retrying D-Bus connection')
      this.connect()
    }, RECONNECT_DELAY_MS)
  }

  private pollDbus() {
    for (const service of Object.values(this.services)) {
      this.requestRoot(service)
    }
  }

  private getValue(
    destination: string,
    path: string,
    callback: (value?: Value) => void
  ) {
    this.bus?.invoke(
      { path, destination, interface: BUS_ITEM, member: 'GetValue' },
      (err, res) => {
        callback(err ? undefined : variantValue(res))
      }
    )
  }

  private initService(owner: string, name: string) {
    const service: Service = { name }
    this.services[owner] = service

    this.app.debug(`${name} is sender ${owner}`)

    this.getValue(name, '/Mgmt/ProcessName', (processName) => {
      if (processName === 'signalk-virtual-device') {
        this.app.debug(`Ignoring virtual device ${name} created by Signal K`)
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete this.services[owner]
        return
      }

      this.getValue(name, '/DeviceInstance', (deviceInstance) => {
        if (deviceInstance === undefined) {
          this.app.debug(`warning: error getting device instance for ${name}`)
          service.deviceInstance = FALLBACK_DEVICE_INSTANCE
        } else {
          service.deviceInstance = deviceInstance as number
        }

        if (!this.options.useDeviceNames) {
          this.requestRoot(service)
          return
        }

        this.app.debug(`requesting custom name for ${name}`)
        this.getValue(name, '/CustomName', (customName) => {
          service.customName =
            typeof customName === 'string' ? camelcase(customName) : ''
          this.app.debug(`got custom name ${service.customName} for ${name}`)
          this.requestRoot(service)
        })
      })
    })
  }

  private requestRoot(service: Service) {
    this.bus?.invoke(
      {
        path: '/',
        destination: service.name,
        interface: BUS_ITEM,
        member: 'GetValue'
      },
      (err, res) => {
        if (err) {
          // Services that do not answer for / are of no interest, as with
          // /DeviceInstance above.
          this.app.debug(
            `warning: error during GetValue on / for ${service.name} ${errorText(err)}`
          )
          return
        }
        this.handleRoot(service, res as Variant)
      }
    )
  }

  private handleRoot(service: Service, res: Variant) {
    // virtual devices answer with the dictionary entries themselves
    const entries =
      res[0][0]?.type === 'a' ? dictEntries(res[1][0]) : dictEntries(res)
    const data: Record<string, Value> = {}
    for (const [key, variant] of entries) {
      data[key] = variantValue(variant)
    }

    service.deviceInstance = data.DeviceInstance as number | undefined

    if (data.FluidType !== undefined) {
      service.fluidType = data.FluidType as number
    }
    if (data.TemperatureType !== undefined) {
      service.temperatureType = data.TemperatureType as number
    }
    if (
      service.name.startsWith('com.victronenergy.switch') &&
      data.Type !== undefined
    ) {
      data.switchType = data.Type
    }

    const instanceName = this.instanceName(service)
    for (const [path, value] of Object.entries(data)) {
      this.messageCallback({
        path: '/' + path,
        senderName: service.name,
        value,
        instanceName,
        fluidType: service.fluidType,
        temperatureType: service.temperatureType,
        switchType: service.switchType
      })
    }
  }

  private instanceName(service: Service): string {
    const mapping = this.options.instanceMappings?.find(
      (mapping) =>
        service.name.startsWith(mapping.type) &&
        String(mapping.venusId) === String(service.deviceInstance)
    )
    if (mapping) {
      return mapping.signalkId
    }
    if (this.options.useDeviceNames && service.customName) {
      return service.customName
    }
    return String(service.deviceInstance)
  }

  private signalReceive(m: DbusMessage) {
    if (
      m.interface === BUS_ITEM &&
      (m.member === 'PropertiesChanged' || m.member === 'ItemsChanged')
    ) {
      this.propertiesChanged(m)
    } else if (
      m.interface === 'org.freedesktop.DBus' &&
      m.member === 'NameOwnerChanged'
    ) {
      this.nameOwnerChanged(m)
    }
  }

  private nameOwnerChanged(m: DbusMessage) {
    const [name, oldOwner, newOwner] = (m.body ?? []) as Array<
      string | undefined
    >
    this.app.debug(`name owner change: ${JSON.stringify(m)}`)

    if (name?.startsWith('com.victronenergy') && newOwner) {
      this.initService(newOwner, name)
    } else if (oldOwner) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete this.services[oldOwner]
    }
  }

  private changedItem(path: string, properties: unknown): ChangedItem {
    const item: ChangedItem = { path }
    for (const [key, variant] of dictEntries(properties)) {
      if (key === 'Text') {
        item.text = variantValue(variant) as string
      } else if (key === 'Value') {
        item.value = variantValue(variant)
      }
    }
    return item
  }

  private propertiesChanged(m: DbusMessage) {
    // { path: '/Dc/0/Power', interface: 'com.victronenergy.BusItem',
    //   member: 'PropertiesChanged', signature: 'a{sv}', sender: ':1.104',
    //   body: [ [ [Object], [Object] ] ] }
    const service = m.sender === undefined ? undefined : this.services[m.sender]

    // see initService on services without /DeviceInstance
    if (!service || service.deviceInstance === undefined) {
      return
    }

    const body = m.body ?? []
    const items =
      m.member === 'ItemsChanged'
        ? dictEntries(body[0]).map(([path, properties]) =>
            this.changedItem(path, properties)
          )
        : [this.changedItem(m.path ?? '', body[0])]

    const instanceName = this.instanceName(service)
    for (const item of items) {
      this.messageCallback({
        path: item.path,
        value: item.value as Value,
        text: item.text,
        instanceName,
        senderName: service.name
      })
    }
  }

  setValue(destination: string, path: string, value: Value) {
    this.app.debug(
      `setValue: ${destination} ${path} = ${JSON.stringify(value)}`
    )
    this.bus?.invoke(
      {
        path,
        destination,
        interface: BUS_ITEM,
        member: 'SetValue',
        // a variant holding a 16 bit integer
        body: [['n', value]],
        signature: 'v'
      },
      (err) => {
        if (err) {
          this.app.error(errorText(err))
        }
      }
    )
  }
}
