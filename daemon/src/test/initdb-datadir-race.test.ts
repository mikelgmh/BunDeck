/**
 * initdb-datadir-race.test.ts — initDatabase debe usar el data-dir vigente EN LA LLAMADA.
 *
 * process.env es global al proceso y `bun test` comparte proceso entre
 * ficheros (el orden de descubrimiento depende del SO). Si initDatabase
 * leyera BUNDECK_DATA_DIR después de su primer await interno, otro fichero
 * podía cambiar la var a mitad de inicialización y la DB se creaba en el
 * TMP ajeno (flakes solo-CI en backups/devices con filas mezcladas).
 * Este test reproduce ese clobber de forma determinista.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as dbModule from '../db';

const { initDatabase } = dbModule;
const DIR_A = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-initdb-race-a-'));

describe('initDatabase fija el data-dir en la llamada', () => {
    // action-runner.test.ts instala un mock global de '../db' (compartido por
    // todo el proceso): si este fichero se importa después, initDatabase es el
    // mock y no hay nada que verificar aquí (el mock también resetea).
    // El mock envuelve la factory en una función anónima (name === '') mientras
    // que la real se llama 'initDatabase': detector fiable probado en 1.4.5.
    const realDb = (initDatabase as any)?.name === 'initDatabase';
    test.if(realDb)('aunque BUNDECK_DATA_DIR cambie antes del primer await interno, usa el dir de la llamada', async () => {
        // Ventana de carrera determinista SIN yields propios: entre fijar env y
        // llamar a initDatabase no hay ningún await, así que el prefijo síncrono
        // de initDatabase ve DIR_A sí o sí. Restauramos env en el mismo tick
        // para no envenenar a otros ficheros (el proceso es compartido).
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
