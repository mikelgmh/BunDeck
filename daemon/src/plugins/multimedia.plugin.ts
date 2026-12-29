/**
 * Native Multimedia Plugin
 * Provides multimedia control actions (play, pause, volume, etc.)
 * con timeout real vía sysrun (sin colgar el ActionRunner).
 */

import { runCommand, isCommandNotFound } from './sysrun'
import { CONTRACT_API_VERSION, CONTRACT_ENGINE } from './contract'
import { readTransportState } from './media-transport-provider'

/**
 * Comando de seek absoluto (posición en segundos) por SO. Pure (testeable):
 * - Windows: SMTC vía PowerShell (TryChangePlaybackPositionAsync, ticks 100ns).
 * - Linux: `playerctl position <seg>` (MPRIS, posición absoluta).
 * - macOS: sin lectura/seek fiable a nivel sistema -> error accionable.
 */
export function buildSeekCommand(platform: string, positionSeconds: number): { command: string; args: string[] } {
    const sec = Number(positionSeconds)
    if (!Number.isFinite(sec) || sec < 0) {
        throw new Error(`Posición de seek no válida: "${positionSeconds}". Usa segundos >= 0`)
    }
    if (platform === 'win32') {
        const ticks = Math.round(sec * 10_000_000)
        const script = [
            '$ErrorActionPreference=\'Stop\'',
            'Add-Type -AssemblyName System.Runtime.WindowsRuntime;',
            '$manager = [System.WindowsRuntimeSystemExtensions]::AsTask([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()).GetAwaiter().GetResult();',
            '$session = $manager.GetCurrentSession();',
            `if ($null -eq $session) { throw 'Sin sesión multimedia activa en Windows para hacer seek' };`,
            `$session.TryChangePlaybackPositionAsync([int64]${ticks}).GetAwaiter().GetResult() | Out-Null;`,
            `'seek-ok'`,
        ].join(' ')
        return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
    }
    if (platform === 'linux') {
        return { command: 'playerctl', args: ['position', String(sec)] }
    }
    if (platform === 'darwin') {
        throw new Error('Seek no soportado en macOS: no hay una API de transporte a nivel sistema fiable (osascript solo conoce apps concretas). Usa la acción seek de spotify.* si la fuente es Spotify.')
    }
    throw new Error(`Seek no soportado en esta plataforma (${platform})`)
}

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

export class MultimediaPlugin {
    private context: PluginContext

    constructor(context: PluginContext) {
        this.context = context
    }

    /**
     * Plugin metadata
     */
    public getManifest() {
        return {
            id: 'multimedia',
            name: 'Multimedia Controls',
            version: '1.2.0',
            description: 'Control media playback and system volume',
            i18n: { es: { name: 'Controles multimedia', description: 'Controla la reproducción multimedia y el volumen del sistema' }, en: { name: 'Multimedia Controls', description: 'Control media playback and system volume' } },
            author: 'BunDeck',
            apiVersion: CONTRACT_API_VERSION,
            engine: CONTRACT_ENGINE,
            category: 'media',
            permissions: ['multimedia', 'system'],
            actions: [
                {
                    id: 'multimedia',
                    name: 'Multimedia Control',
                    description: 'Control media playback (play, pause, volume, etc.)',
                    i18n: { es: { name: 'Control multimedia', description: 'Controla la reproducción multimedia (reproducir, pausar, volumen, etc.)' }, en: { name: 'Multimedia Control', description: 'Control media playback (play, pause, volume, etc.)' } },
                    icon: 'Volume2',
                    surface: 'control',
                    component: 'media-transport',
                    timeoutMs: 15000,
                    variables: [
                        { name: 'multimediaMuted', type: 'bool', label: 'Silenciado', i18n: { es: { label: 'Silenciado' }, en: { label: 'Muted' } } },
                        { name: 'multimediaPlaying', type: 'bool', label: 'Reproduciendo', i18n: { es: { label: 'Reproduciendo' }, en: { label: 'Playing' } } },
                        { name: 'multimediaVolume', type: 'numeric', label: 'Volumen maestro', i18n: { es: { label: 'Volumen maestro' }, en: { label: 'Master volume' } } },
                    ],
                    schema: {
                        type: 'object',
                        properties: {
                            action: {
                                type: 'string',
                                title: 'Acción multimedia',
                                enum: ['play', 'pause', 'playpause', 'stop', 'next', 'previous', 'volumeup', 'volumedown', 'mute', 'seek'],
                                default: 'playpause',
                                description: 'The multimedia action to perform',
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'play', label: 'Play' },
                                        { value: 'pause', label: 'Pause' },
                                        { value: 'playpause', label: 'Play/Pause' },
                                        { value: 'stop', label: 'Stop' },
                                        { value: 'next', label: 'Siguiente' },
                                        { value: 'previous', label: 'Anterior' },
                                        { value: 'volumeup', label: 'Subir Volumen' },
                                        { value: 'volumedown', label: 'Bajar Volumen' },
                                        { value: 'mute', label: 'Silenciar' },
                                        { value: 'seek', label: 'Seek (ir a posición)' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Acción multimedia', 'description': 'La acción multimedia a realizar', 'options': { 'play': 'Reproducir', 'pause': 'Pausar', 'playpause': 'Reproducir/Pausar', 'stop': 'Detener', 'next': 'Siguiente', 'previous': 'Anterior', 'volumeup': 'Subir Volumen', 'volumedown': 'Bajar Volumen', 'mute': 'Silenciar', 'seek': 'Seek (ir a posición)' } }, en: { 'title': 'Media action', 'description': 'The multimedia action to perform', 'options': { 'play': 'Play', 'pause': 'Pause', 'playpause': 'Play/Pause', 'stop': 'Stop', 'next': 'Next', 'previous': 'Previous', 'volumeup': 'Volume up', 'volumedown': 'Volume down', 'mute': 'Mute', 'seek': 'Seek to position' } } },},
                            positionSeconds: {
                                type: 'number',
                                title: 'Posición (segundos)',
                                description: 'Posición absoluta objetivo en segundos (0 = inicio). Solo con la acción seek.',
                                minimum: 0,
                                default: 0,
                                ui: { component: 'input', type: 'number', placeholder: '90' },
                                visibleWhen: { field: 'action', values: ['seek'] },
                                i18n: { es: { 'title': 'Posición (segundos)', 'description': 'Posición absoluta en segundos (0 = inicio). Solo con seek.', 'placeholder': '90' }, en: { 'title': 'Position (seconds)', 'description': 'Absolute position in seconds (0 = start). Seek action only.', 'placeholder': '90' } },
                            },
                        },
                        required: ['action']
                    }
                }
            ]
        }
    }

    /**
     * Get action handlers
     */
    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('multimedia', this.executeMultimediaAction.bind(this))
        return handlers
    }

    /**
     * Execute multimedia action
     */
    private async executeMultimediaAction(params: any, context: any): Promise<any> {
        const { action } = params

        // Normalizar el nombre de la acción (convertir a lowercase para comparación)
        const normalizedAction = action?.toLowerCase() || ''

        this.context.log('info', `Multimedia action: ${action}`, { normalizedAction })

        // Seek (aditivo): valida la posición antes de tocar el sistema. El
        // resultado incluye `playing` leído del provider existente
        // (media-transport-provider solo expone playing, no título: title
        // queda fuera sin reescribir el provider). Las acciones viejas no
        // pagan la lectura extra.
        if (normalizedAction === 'seek') {
            const positionSeconds = Number(params?.positionSeconds)
            if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
                throw new Error('La acción seek requiere "positionSeconds" numérico >= 0 (posición absoluta en segundos)')
            }
            const result = await this.executeSeek(positionSeconds)
            const transport = await readTransportState().catch(() => ({ playing: null, simulated: true, source: 'none' }))
            return { ...result, positionSeconds, playing: transport.playing, transportSource: transport.source }
        }

        // Detectar sistema operativo
        const isWindows = process.platform === 'win32'
        const isMac = process.platform === 'darwin'
        const isLinux = process.platform === 'linux'

        if (isWindows) {
            return await this.executeWindowsMultimedia(normalizedAction)
        } else if (isMac) {
            return await this.executeMacMultimedia(normalizedAction)
        } else if (isLinux) {
            return await this.executeLinuxMultimedia(normalizedAction)
        } else {
            throw new Error(`Unsupported platform: ${process.platform}`)
        }
    }

    private async executeSeek(positionSeconds: number): Promise<any> {
        const { command, args } = buildSeekCommand(process.platform, positionSeconds)
        try {
            const r = await runCommand([command, ...args], { timeoutMs: 15000 })
            if (r.exitCode !== 0) {
                throw new Error(`El comando de seek terminó con código ${r.exitCode}: ${r.stderr.slice(0, 200)}`)
            }
            this.context.log('info', `Multimedia seek executed: ${positionSeconds}s`, { exitCode: r.exitCode })
            const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
            return { action: 'seek', executed: true, exitCode: r.exitCode, platform }
        } catch (error) {
            if (isCommandNotFound(error)) {
                throw new Error(`"${command}" no disponible para seek. Instala playerctl en Linux (ej. "sudo apt install playerctl").`)
            }
            this.context.log('error', `Multimedia seek failed: ${error}`, { positionSeconds })
            throw error
        }
    }

    /**
     * Execute multimedia actions on Windows using PowerShell
     * con timeout real (sysrun mata el proceso si se cuelga).
     */
    private async executeWindowsMultimedia(action: string): Promise<any> {
        const command = 'powershell.exe'
        let args: string[] = []

        // Códigos de teclas multimedia de Windows
        switch (action) {
            case 'mute':
            case 'volumemute':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]173)']
                break
            case 'volumeup':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]175)']
                break
            case 'volumedown':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]174)']
                break
            case 'playpause':
            case 'play':
            case 'pause':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]179)']
                break
            case 'next':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]176)']
                break
            case 'prev':
            case 'previous':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]177)']
                break
            case 'stop':
                args = ['-Command', '(New-Object -ComObject WScript.Shell).SendKeys([char]178)']
                break
            default:
                throw new Error(`Unknown multimedia action: ${action}`)
        }

        try {
            const r = await runCommand([command, ...args], { timeoutMs: 15000 })
            if (r.exitCode !== 0) {
                throw new Error(`El comando multimedia terminó con código ${r.exitCode}: ${r.stderr.slice(0, 200)}`)
            }

            this.context.log('info', `Multimedia action executed: ${action}`, { exitCode: r.exitCode })

            return {
                action,
                executed: true,
                exitCode: r.exitCode,
                platform: 'windows'
            }
        } catch (error) {
            if (isCommandNotFound(error)) {
                throw new Error(`PowerShell no disponible para la acción multimedia "${action}".`)
            }
            this.context.log('error', `Multimedia action failed: ${error}`, { action })
            throw error
        }
    }

    /**
     * Execute multimedia actions on macOS using osascript/AppleScript
     */
    private async executeMacMultimedia(action: string): Promise<any> {
        const command = 'osascript'
        let args: string[] = []

        switch (action) {
            case 'mute':
            case 'volumemute':
                args = ['-e', 'set volume output muted true']
                break
            case 'volumeup':
                args = ['-e', 'set volume output volume (output volume of (get volume settings) + 10)']
                break
            case 'volumedown':
                args = ['-e', 'set volume output volume (output volume of (get volume settings) - 10)']
                break
            case 'playpause':
            case 'play':
            case 'pause':
                args = ['-e', 'tell application "System Events" to key code 49'] // Space bar
                break
            case 'next':
                args = ['-e', 'tell application "System Events" to key code 124'] // Right arrow
                break
            case 'previous':
                args = ['-e', 'tell application "System Events" to key code 123'] // Left arrow
                break
            default:
                throw new Error(`Unknown multimedia action: ${action}`)
        }

        try {
            const r = await runCommand([command, ...args], { timeoutMs: 15000 })
            if (r.exitCode !== 0) {
                throw new Error(`osascript terminó con código ${r.exitCode}: ${r.stderr.slice(0, 200)}`)
            }

            this.context.log('info', `Multimedia action executed: ${action}`, { exitCode: r.exitCode })

            return {
                action,
                executed: true,
                exitCode: r.exitCode,
                platform: 'macos'
            }
        } catch (error) {
            if (isCommandNotFound(error)) {
                throw new Error(`osascript no disponible para la acción multimedia "${action}".`)
            }
            this.context.log('error', `Multimedia action failed: ${error}`, { action })
            throw error
        }
    }

    /**
     * Execute multimedia actions on Linux using pactl/playerctl
     */
    private async executeLinuxMultimedia(action: string): Promise<any> {
        let command: string
        let args: string[] = []

        switch (action) {
            case 'mute':
            case 'volumemute':
                command = 'pactl'
                args = ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']
                break
            case 'volumeup':
                command = 'pactl'
                args = ['set-sink-volume', '@DEFAULT_SINK@', '+5%']
                break
            case 'volumedown':
                command = 'pactl'
                args = ['set-sink-volume', '@DEFAULT_SINK@', '-5%']
                break
            case 'playpause':
            case 'play':
            case 'pause':
                command = 'playerctl'
                args = ['play-pause']
                break
            case 'next':
                command = 'playerctl'
                args = ['next']
                break
            case 'previous':
                command = 'playerctl'
                args = ['previous']
                break
            case 'stop':
                command = 'playerctl'
                args = ['stop']
                break
            default:
                throw new Error(`Unknown multimedia action: ${action}`)
        }

        try {
            const r = await runCommand([command, ...args], { timeoutMs: 15000 })
            if (r.exitCode !== 0) {
                throw new Error(`"${command}" terminó con código ${r.exitCode}: ${r.stderr.slice(0, 200)}. Quizá falta instalar ${command} (pactl/playerctl).`)
            }

            this.context.log('info', `Multimedia action executed: ${action}`, { exitCode: r.exitCode })

            return {
                action,
                executed: true,
                exitCode: r.exitCode,
                platform: 'linux'
            }
        } catch (error) {
            if (isCommandNotFound(error)) {
                throw new Error(`No se encontró "${command}" para la acción "${action}". Instala pactl/playerctl (ej. "sudo apt install pulseaudio-utils playerctl").`)
            }
            this.context.log('error', `Multimedia action failed: ${error}`, { action })
            throw error
        }
    }

    /**
     * Cleanup resources
     */
    public dispose(): void {
        // Cleanup if needed
    }
}
