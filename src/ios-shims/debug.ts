const noop = () => undefined
export default () => Object.assign(noop, { enabled: false })
