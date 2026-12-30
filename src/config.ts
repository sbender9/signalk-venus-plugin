import { Type, type Static } from 'typebox'

const INSTANCE_MAPPING_TYPES = [
  'com.victronenergy.battery',
  'com.victronenergy.tank',
  'com.victronenergy.solarcharger',
  'com.victronenergy.vebus',
  'com.victronenergy.motordrive'
] as const

const INSTALL_TYPES = ['mqtt', 'mqtts', 'local', 'remote', 'vrm'] as const

/**
 * The block list and ignored senders offer what the plugin has seen so far,
 * so the schema is built each time the admin UI asks for it.
 */
export function configSchema(
  knownPaths: string[] = [],
  knownSenders: string[] = []
) {
  return Type.Object({
    installType: Type.Enum(INSTALL_TYPES, {
      title: 'How to connect to Venus D-Bus',
      enumNames: [
        'Connect to remote Venus installation via MQTT (Plain text)',
        'Connect to remote Venus installation via MQTT (SSL)',
        'Connect to localhost via dbus (signalk-server is running on a Venus device)',
        'Connect to remote Venus installation via dbus',
        'Connect to remote Venus installation via VRM'
      ],
      default: 'mqtt'
    }),
    dbusAddress: Type.String({
      title: 'Address for remote Venus device (D-Bus address notation)',
      default: 'tcp:host=192.168.1.57,port=78'
    }),
    MQTT: Type.Object({
      host: Type.String({ title: 'Venus MQTT Host', default: 'venus.local' }),
      password: Type.Optional(Type.String({ title: 'Venus MQTT Password' }))
    }),
    VRM: Type.Object({
      portalId: Type.Optional(Type.String({ title: 'VRM Portal Id' })),
      userName: Type.Optional(Type.String({ title: 'VRM Email' })),
      password: Type.Optional(Type.String({ title: 'VRM Password' }))
    }),
    pollInterval: Type.Number({
      title: 'Interval (in seconds) to poll venus for current values',
      default: 20
    }),
    useDeviceNames: Type.Boolean({
      title: 'Use the device names for paths',
      default: false
    }),
    usePosition: Type.Boolean({
      title: 'Use the position from Venus OS',
      default: true
    }),
    relayPath0: Type.String({
      title: 'The Signal K path for relay 1',
      default: 'electrical.switches.venus-0'
    }),
    relayDisplayName0: Type.Optional(
      Type.String({ title: 'The Display Name for relay 1 (meta)' })
    ),
    relayPath1: Type.String({
      title: 'The Signal K path for relay 2',
      default: 'electrical.switches.venus-1'
    }),
    relayDisplayName1: Type.Optional(
      Type.String({ title: 'The Display Name for relay 2 (meta)' })
    ),
    instanceMappings: Type.Optional(
      Type.Array(
        Type.Object({
          type: Type.Enum(INSTANCE_MAPPING_TYPES, {
            enumNames: [
              'Battery',
              'Tank',
              'Solar Charger',
              'VE.Bus',
              'Motor Drive'
            ]
          }),
          venusId: Type.Number({
            title: 'Venus Device Instance',
            description: '(Example: 257)'
          }),
          signalkId: Type.String({
            title: 'Signal K Instance',
            description: '(Example: house)'
          })
        }),
        {
          title: 'Instance Mappings',
          description: 'Map venus device instance numbers to Signal K instances'
        }
      )
    ),
    temperatureMappings: Type.Optional(
      Type.Array(
        Type.Object({
          venusId: Type.Number({ title: 'Venus Device Instance', default: 23 }),
          signalkPath: Type.String({
            title: 'Signal K Path',
            default: 'environment.inside.refrigerator.temperature'
          })
        }),
        {
          title: 'Temperature Mappings',
          description: 'Map temperature inputs to Signal K paths'
        }
      )
    ),
    blacklist: Type.Optional(
      Type.Array(
        Type.String({
          enum: knownPaths.length > 0 ? knownPaths : ['no known paths yet']
        }),
        { title: 'Block List', description: 'These paths will be ignored' }
      )
    ),
    ignoredSenders: Type.Optional(
      Type.Array(
        Type.String({
          enum:
            knownSenders.length > 0 ? knownSenders : ['no known senders yet']
        }),
        {
          title: 'Ignored Senders',
          description: 'These senders will be ignored'
        }
      )
    )
  })
}

export type Config = Static<ReturnType<typeof configSchema>>

// The server only uses schema defaults to seed the admin form; start()
// receives `{}` for a plugin that has never been configured.
export const DEFAULTS: Config = {
  installType: 'mqtt',
  dbusAddress: 'tcp:host=192.168.1.57,port=78',
  MQTT: { host: 'venus.local' },
  VRM: {},
  pollInterval: 20,
  useDeviceNames: false,
  usePosition: true,
  relayPath0: 'electrical.switches.venus-0',
  relayPath1: 'electrical.switches.venus-1'
}

export function withDefaults(partial: Partial<Config>): Config {
  return {
    ...DEFAULTS,
    ...partial,
    MQTT: { ...DEFAULTS.MQTT, ...partial.MQTT },
    VRM: { ...DEFAULTS.VRM, ...partial.VRM }
  }
}
