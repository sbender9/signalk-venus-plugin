// The parts of dbus-native 0.2 this plugin uses; the package ships no types.
declare module 'dbus-native' {
  import type { EventEmitter } from 'node:events'
  import type { Socket } from 'node:net'

  /** A D-Bus variant: its signature tree and its value. */
  export type Variant = [Array<{ type: string; child: unknown[] }>, unknown[]]

  export interface DbusMessage {
    serial?: number
    path?: string
    destination?: string
    interface?: string
    member?: string
    sender?: string
    signature?: string
    body?: unknown[]
  }

  export interface Connection extends EventEmitter {
    stream?: Socket
  }

  export type Callback<T> = (err: unknown, result: T) => void

  export interface Bus {
    connection: Connection
    invoke(message: DbusMessage, callback: Callback<unknown>): void
    listNames(callback: Callback<string[]>): void
    getNameOwner(name: string, callback: Callback<string>): void
    addMatch(rule: string, callback: Callback<unknown>): void
  }

  export interface ClientOptions {
    busAddress?: string
    authMethods?: string[]
  }

  const dbus: {
    createClient(options: ClientOptions): Bus
    sessionBus(): Bus
    systemBus(): Bus
  }
  export default dbus
}
