/**
 * Shared utilities for the system plugins.
 * No new dependencies: only Bun.spawn + the global fetch.
 */

export interface RunResult {
    stdout: string
    stderr: string
    exitCode: number
}

export interface RunOptions {
    /** Timeout in ms (default 15000). */
    timeoutMs?: number
    /** Standard input for the process. */
    stdin?: string
    /** Working directory (defaults to the process's). */
    cwd?: string
    /**
     * Extra environment variables (merged over `process.env`).
     * Useful to force English output (`{ LC_ALL: 'C' }`) in
     * localized tools such as `pactl`.
     */
    env?: Record<string, string>
}

const DEFAULT_TIMEOUT_MS = 15000

/**
 * Runs a system command and returns stdout/stderr/exitCode.
 * Throws if the binary does not exist (for graceful degradation in the caller).
 */
export async function runCommand(cmd: string[], opts: RunOptions = {}): Promise<RunResult> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    let proc: any
    try {
        proc = Bun.spawn(cmd as any, {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            ...(opts.cwd ? { cwd: opts.cwd } : {}),
            ...(opts.env ? { env: { ...process.env, ...opts.env } as any } : {}),
        } as any)
    } catch (error) {
        throw commandNotFoundError(cmd[0], error)
    }
    if (opts.stdin !== undefined) {
        try {
            const writer = proc.stdin?.writer?.() ?? proc.stdin
            if (writer && typeof writer.write === 'function') {
                writer.write(opts.stdin)
                if (typeof writer.close === 'function') writer.close()
            }
        } catch {
            // best-effort: most commands do not need stdin
        }
    }
    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        try { proc.kill() } catch { /* already finished */ }
    }, timeoutMs)
    let stdout = ''
    let stderr = ''
    try {
        stdout = await new Response(proc.stdout).text()
        stderr = await new Response(proc.stderr).text()
        await proc.exited
    } finally {
        clearTimeout(timer)
    }
    if (timedOut) {
        throw new Error(`El comando tardó demasiado (límite ${timeoutMs} ms): ${cmd.join(' ')}`)
    }
    return { stdout, stderr, exitCode: proc.exitCode ?? 0 }
}

/** Does the error indicate that the binary does not exist? */
export function isCommandNotFound(error: unknown): boolean {
    const msg = error instanceof Error ? `${error.message} ${String((error as any).code ?? '')}` : String(error)
    return /ENOENT|not found|no such file|no se encontr|nicht gefunden|command not found|fue reconocido/i.test(msg)
}

function commandNotFoundError(cmd: string, cause: unknown): Error {
    const detail = cause instanceof Error && cause.message ? `: ${cause.message}` : ''
    const err = new Error(`No se encontró el comando "${cmd}"${detail}`)
    ;(err as any).code = 'COMMAND_NOT_FOUND'
    return err
}

/** Opens a URL with the system's default application. */
export async function openUrl(url: string, run: typeof runCommand = runCommand): Promise<void> {
    if (!/^https?:\/\//i.test(url)) {
        throw new Error(`URL no válida para abrir: "${url}" (debe empezar por http:// o https://)`)
    }
    const platform = process.platform
    if (platform === 'win32') {
        await run(['cmd', '/c', 'start', '""', url])
    } else if (platform === 'darwin') {
        await run(['open', url])
    } else {
        await run(['xdg-open', url])
    }
}

/** Throws a friendly error when a system tool is missing. */
export function missingToolError(tool: string, installHint: string): Error {
    return new Error(
        `No se encontró "${tool}" en este equipo. ${installHint} ` +
        `Si ya está instalado, comprueba que esté en el PATH y reintenta.`
    )
}
