/**
 * network-ips.test.ts — GET /api/v1/network/ips returns LAN IPv4 sorted by
 * likely reachability (home ranges first).
 *
 * Regression: `networkInterfaces()` yields OS order and the first entry is
 * often a VPN/virtual adapter without local hairpin, so the panel QR/link
 * (which uses the first IP) pointed at an unreachable host. The endpoint now
 * sorts with the same rank as `filterAndRankLanIps` (192.168/10/172.16-31
 * first) without filtering, so tailnets stay available.
 */
import { describe, it, expect, beforeAll, mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-network-ips-'));
process.env.BUNDECK_DATA_DIR = TMP;

mock.module('os', () => ({
  networkInterfaces: () => ({
    vpn: [{ family: 'IPv4', internal: false, address: '100.107.241.26' }],
    eth: [{ family: 'IPv4', internal: false, address: '192.168.68.56' }],
    wsl: [{ family: 'IPv4', internal: false, address: '172.25.80.1' }],
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    v6: [{ family: 'IPv6', internal: false, address: 'fe80::1' }],
  }),
}));

import { initDatabase, DatabaseService } from '../db';
import { handleSystem } from '../api/system';

let db: DatabaseService;
const services: any = { wsManager: { broadcast: (..._a: any[]) => {} } };

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

describe('GET /api/v1/network/ips', () => {
  it('sorted by reachability: home ranges before VPN/virtual, no loopback/IPv6', async () => {
    const res = await handleSystem(
      new Request('http://localhost:3001/api/v1/network/ips'),
      {
        url: new URL('http://localhost:3001/api/v1/network/ips'),
        method: 'GET',
        path: '/api/v1/network/ips',
        db,
        services,
      },
    );
    expect(res).toBeDefined();
    const body = await res!.json();
    expect(body.ips).toEqual(['192.168.68.56', '172.25.80.1', '100.107.241.26']);
  });
});
