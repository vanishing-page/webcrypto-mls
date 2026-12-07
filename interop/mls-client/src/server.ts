// Starts the adapter's gRPC server: `node src/server.ts -p <port>`.
// Prints one "listening" line on stdout once bound; the runner script
// does not rely on it and probes the port instead.
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import { fileURLToPath } from 'node:url'
import { makeService } from './service.ts'
import { Store } from './state.ts'

const PROTO = fileURLToPath(
    new URL('../proto/mls_client.proto', import.meta.url))

function port (argv:string[]):number {
    const i = argv.indexOf('-p')
    const raw = i === -1 ? (process.env.PORT ?? '50053') : argv[i + 1]
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new Error(`Invalid port: ${raw}`)
    }
    return n
}

const definition = protoLoader.loadSync(PROTO, {
    keepCase: true,
    longs: Number,
    enums: Number,
    defaults: true,
    oneofs: true,
})
const loaded = grpc.loadPackageDefinition(definition) as unknown as {
    mls_client:{ MLSClient:grpc.ServiceClientConstructor }
}

const server = new grpc.Server()
server.addService(
    loaded.mls_client.MLSClient.service,
    makeService(new Store()),
)

const address = `127.0.0.1:${port(process.argv.slice(2))}`
server.bindAsync(
    address,
    grpc.ServerCredentials.createInsecure(),
    (err, bound) => {
        if (err) {
            console.error(`bind ${address} failed: ${err.message}`)
            process.exit(1)
        }
        console.log(`webcrypto-mls interop adapter listening on ${bound}`)
    },
)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
        server.tryShutdown(() => process.exit(0))
        setTimeout(() => process.exit(0), 2000).unref()
    })
}
