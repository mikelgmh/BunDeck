/**
 * obs-volume-virtualcam.test.ts — Volumen por fuente y cámara virtual OBS
 * contra un fake obs-websocket v5 local (Bun.serve websocket, puerto efímero):
 * verifica requests exactos Get/SetInputVolume y *VirtualCam sin OBS real.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { ObsPlugin } from '../plugins/obs.plugin'

const servers: any[] = []
afterEach(() => { for (const s of servers.splice(0)) { try { s.stop(true) } catch { /* noop */ } } })

interface Recorded { requestType: string; requestData: any }

function startFakeObs(canned: (type: string, data: any) => any) {
    const requests: Recorded[] = []
    const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        fetch(req, srv) {
            if ((srv as any).upgrade(req)) return undefined as any
            return new Response('no', { status: 400 })
        },
        websocket: {
            open(ws: any) {
                ws.send(JSON.stringify({ op: 0, d: { rpcVersion: 1 } }))
            },
            message(ws: any, raw: any) {
                let msg: any
                try { msg = JSON.parse(String(raw)) } catch { return }
                if (msg.op === 1) {
                    ws.send(JSON.stringify({ op: 2, d: { rpcVersion: 1 } }))
                } else if (msg.op === 6) {
                    const { requestType, requestId, requestData } = msg.d ?? {}
                    requests.push({ requestType, requestData })
                    ws.send(JSON.stringify({
                        op: 7,
                        d: { requestType, requestId, requestStatus: { result: true, code: 100 }, responseData: canned(requestType, requestData) ?? {} },
                    }))
                }
            },
        },
    } as any)
    servers.push(server)
    return { server, requests, port: server.port }
}

const plugin = new ObsPlugin({ log: () => {} } as any)
const handlers = () => plugin.getActionHandlers()

describe('OBS volume + virtualcam (fake v5)', () => {
    it('volume (dB) envía SetInputVolume con inputName/inputVolumeDb', async () => {
        const { requests, port } = startFakeObs(() => ({}))
        const res = await handlers().get('volume')!({ host: '127.0.0.1', port, source: 'Micrófono', volumeDb: -6, timeoutMs: 5000 }, {})
        expect(res).toMatchObject({ action: 'volume', source: 'Micrófono', volumeDb: -6 })
        expect(requests).toEqual([{ requestType: 'SetInputVolume', requestData: { inputName: 'Micrófono', inputVolumeDb: -6 } }])
    })

    it('volume (mul) envía inputVolumeMul; sin ambos, error antes de conectar', async () => {
        const { requests, port } = startFakeObs(() => ({}))
        await handlers().get('volume')!({ host: '127.0.0.1', port, source: 'Micrófono', volumeMul: 0.5, timeoutMs: 5000 }, {})
        expect(requests[0].requestData).toEqual({ inputName: 'Micrófono', inputVolumeMul: 0.5 })
        await expect(handlers().get('volume')!({ host: '127.0.0.1', port, source: 'Micrófono' }, {})).rejects.toThrow(/volumeDb.*volumeMul|volumeMul/)
        await expect(handlers().get('volume')!({ host: '127.0.0.1', port, volumeDb: -3 }, {})).rejects.toThrow(/source/)
    })

    it('volume-read envía GetInputVolume y devuelve dB/mul', async () => {
        const { requests, port } = startFakeObs(() => ({ inputVolumeDb: -12.5, inputVolumeMul: 0.25 }))
        const res = await handlers().get('volume-read')!({ host: '127.0.0.1', port, source: 'Desktop', timeoutMs: 5000 }, {})
        expect(res).toMatchObject({ action: 'volume-read', source: 'Desktop', volumeDb: -12.5, volumeMul: 0.25 })
        expect(requests).toEqual([{ requestType: 'GetInputVolume', requestData: { inputName: 'Desktop' } }])
    })

    it('virtualcam start/stop/toggle/status usan los requestType v5 exactos', async () => {
        const { requests, port } = startFakeObs((type) => type === 'GetVirtualCamStatus' ? { outputActive: true } : { outputActive: type !== 'StopVirtualCam' })
        const start = await handlers().get('virtualcam')!({ host: '127.0.0.1', port, action: 'start', timeoutMs: 5000 }, {})
        expect(start).toMatchObject({ action: 'virtualcam', requestType: 'StartVirtualCam', outputActive: true })
        const status = await handlers().get('virtualcam')!({ host: '127.0.0.1', port, action: 'status', timeoutMs: 5000 }, {})
        expect(status.requestType).toBe('GetVirtualCamStatus')
        expect(status.outputActive).toBe(true)
        await handlers().get('virtualcam')!({ host: '127.0.0.1', port, action: 'stop', timeoutMs: 5000 }, {})
        await handlers().get('virtualcam')!({ host: '127.0.0.1', port, action: 'toggle', timeoutMs: 5000 }, {})
        expect(requests.map((r) => r.requestType)).toEqual(['StartVirtualCam', 'GetVirtualCamStatus', 'StopVirtualCam', 'ToggleVirtualCam'])
        await expect(handlers().get('virtualcam')!({ host: '127.0.0.1', port, action: 'bogus' }, {})).rejects.toThrow(/start.*stop.*toggle.*status|action/)
    })
})
