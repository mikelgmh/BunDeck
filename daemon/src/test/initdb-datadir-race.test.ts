/**
 * initdb-datadir-race.test.ts — initDatabase must use the data-dir in effect AT CALL TIME.
 *
 * process.env is process-global and `bun test` shares one process across
 * files (discovery order depends on the OS). If initDatabase
 * read BUNDECK_DATA_DIR after its first internal await, another file
 * could swap the var mid-initialization and the DB would land in someone
 * else's TMP (CI-only flakes in backups/devices with mixed rows).
 * This test reproduces that clobber deterministically.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as dbModule from '../db';

const { initDatabase } = dbModule;
const DIR_A = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-initdb-race-a-'));

describe('initDatabase fija el data-dir en la llamada', () => {
    // action-runner.test.ts installs a global '../db' mock (shared across
    // the whole process): if this file is imported afterwards, initDatabase is the
    // mock and there is nothing to verify here (the mock resets too).
    // The mock wraps the factory in an anonymous function (name === '') while
    // the real one is named 'initDatabase': a reliable detector proven on 1.4.5.
    const realDb = (initDatabase as any)?.name === 'initDatabase';
    test.if(realDb)('aunque BUNDECK_DATA_DIR cambie antes del primer await interno, usa el dir de la llamada', async () => {
        // Deterministic race window with NO own yields: between pinning the env and
        // calling initDatabase there is no await, so initDatabase's synchronous prefix
        // sees DIR_A no matter what. We restore the env in the same tick
        // so other files are not poisoned (the process is shared).
        const prev = process.env.BUNDECK_DATA_DIR;
        process.env.BUNDECK_DATA_DIR = DIR_A;
        let p: Promise<void>;
        try {
            p = initDatabase();
        } finally {
            if (prev === undefined) delete process.env.BUNDECK_DATA_DIR;
            else process.env.BUNDECK_DATA_DIR = prev;
        }
        await p;
        expect(fs.existsSync(path.join(DIR_A, 'db.sqlite'))).toBe(true);
    });
});
