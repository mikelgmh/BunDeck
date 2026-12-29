/**
 * Transporte UDP mínimo para los drivers LAN (WiZ/LIFX/Kasa/Yeelight).
 * Socket efímero por operación, timeout corto y cierre siempre: ningún
 * escaneo deja sockets abiertos ni broadcasts en bucle.
 */
import dgram from 'node:dgram';

export interface UdpPacket {
    data: Buffer;
    address: string;
    port: number;
}

export interface UdpReply extends UdpPacket {
    from: string;
    fromPort: number;
}

export interface UdpTransport {
    /** Envía todos los paquetes y recoge respuestas durante `waitMs`. */
    exchange(packets: UdpPacket[], waitMs: number): Promise<UdpReply[]>;
    /** Envía sin esperar respuesta (fire-and-forget, con cierre garantizado). */
    send(packets: UdpPacket[]): Promise<void>;
}

export const defaultUdpTransport: UdpTransport = {
    exchange(packets, waitMs) {
        return new Promise((resolve) => {
            if (packets.length === 0) return resolve([]);
            const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            const replies: UdpReply[] = [];
            let closed = false;
            const finish = () => {
                if (closed) return;
                closed = true;
                try { socket.close(); } catch { /* ya cerrado */ }
                resolve(replies);
            };
            const timer = setTimeout(finish, Math.max(50, waitMs));
            socket.on('error', () => finish());
            socket.on('message', (msg, rinfo) => {
                replies.push({ data: Buffer.from(msg), address: rinfo.address, port: rinfo.port, from: rinfo.address, fromPort: rinfo.port });
            });
            socket.bind(0, () => {
                try { socket.setBroadcast(true); } catch { /* no crítico en unicast */ }
                let pending = packets.length;
                const doneOne = () => { if (--pending <= 0 && waitMs <= 0) finish(); };
                for (const p of packets) {
                    try {
                        socket.send(p.data, p.port, p.address, () => doneOne());
                    } catch { doneOne(); }
                }
                if (waitMs <= 0 && pending <= 0) finish();
            });
        });
    },
    async send(packets) {
        if (packets.length === 0) return;
        await new Promise<void>((resolve) => {
            const socket = dgram.createSocket({ type: 'udp4' });
            let pending = packets.length;
            const finish = () => {
                try { socket.close(); } catch { /* noop */ }
                resolve();
            };
            const timer = setTimeout(finish, 250);
            socket.on('error', () => { clearTimeout(timer); finish(); });
            socket.bind(0, () => {
                try { socket.setBroadcast(true); } catch { /* noop */ }
                for (const p of packets) {
                    socket.send(p.data, p.port, p.address, () => {
                        if (--pending <= 0) { clearTimeout(timer); finish(); }
                    });
                }
            });
        });
    },
};
