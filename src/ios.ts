import type { ServerAPI } from '@signalk/server-api'
import { VenusToSignalK, type PutRegistrar } from './venusToDeltas.js'

// WilhelmSK connects to Venus devices directly and converts their messages
// with this bundle (vite.ios.config.ts) instead of running the plugin.
declare global {
  var getToDelta: (putRegistrar: PutRegistrar) => VenusToSignalK['toDelta']
}

globalThis.getToDelta = (putRegistrar) => {
  const app = { getSelfPath: () => undefined } as unknown as ServerAPI
  const vsk = new VenusToSignalK(app, {}, putRegistrar)
  return vsk.toDelta.bind(vsk)
}
