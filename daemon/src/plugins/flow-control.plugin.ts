/**
 * Native Flow Plugin — primitivas del motor de flujos usables también como
 * acciones sueltas (`data.actions`) y en secuencias legacy:
 * wait, set-var, toggle-var, get-var, log.
 *
 * Las escrituras de variables pasan por los hooks del ActionRunner para que
 * disparen automatizaciones `var` y el broadcast `var.changed`.
 */

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
    getSetting?: (key: string) => string | null
    setSetting?: (key: string, value: string) => void
    deleteSetting?: (key: string) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

export interface FlowVarHooks {
    getVar(name: string): { name: string; type: string; value: any } | undefined;
    setVar(name: string, value: any): boolean;
}

const MAX_WAIT_MS = 120000;

function coerceVarValue(type: string, value: any): any {
    if (type === 'num') {
        const n = typeof value === 'number' ? value : Number(value);
        return Number.isFinite(n) ? n : 0;
    }
    if (type === 'bool') {
        return value === true || value === 'true' || value === '1' || (typeof value === 'number' && value !== 0);
    }
    return value === undefined || value === null ? '' : String(value);
}

export class FlowControlPlugin {
    private context: PluginContext
    private hooks: FlowVarHooks | null = null

    constructor(context: PluginContext) {
        this.context = context
    }

    public setVarHooks(hooks: FlowVarHooks): void {
        this.hooks = hooks
    }

    public getManifest() {
        return {
            id: 'flow',
            name: 'Flujos',
            version: '1.1.0',
            description: 'Primitivas del motor de flujos: esperas, variables, contadores y registro',
            i18n: { es: { name: 'Flujos', description: 'Primitivas del motor de flujos: esperas, variables, contadores y registro' }, en: { name: 'Flows', description: 'Flow-engine primitives: waits, variables, counters and logging' } },
            author: 'BunDeck',
            permissions: ['system', 'utility'],
            actions: [
                {
                    id: 'wait',
                    name: 'Esperar',
                    description: 'Pausa la ejecución durante N milisegundos',
                    i18n: { es: { name: 'Esperar', description: 'Pausa la ejecución durante N milisegundos' }, en: { name: 'Wait', description: 'Pause execution for N milliseconds' } },
                    icon: 'Timer',
                    schema: {
                        type: 'object',
                        properties: {
                            ms: {
                                type: 'number', title: 'Milisegundos',
                                description: 'Tiempo de espera (0-120000)',
                                default: 1000, minimum: 0, maximum: MAX_WAIT_MS,
                                ui: { component: 'input', type: 'number', min: 0, max: MAX_WAIT_MS, placeholder: '1000' }
                            ,
                                i18n: { es: { 'title': 'Milisegundos', 'description': 'Tiempo de espera (0-120000)', 'placeholder': '1000' }, en: { 'title': 'Milliseconds', 'description': 'Wait time (0-120000)', 'placeholder': '1000' } },}
                        }
                    }
                },
                {
                    id: 'set-var',
                    name: 'Fijar variable',
                    description: 'Asigna un valor a una variable global del motor de flujos',
                    i18n: { es: { name: 'Fijar variable', description: 'Asigna un valor a una variable global del motor de flujos' }, en: { name: 'Set variable', description: 'Assign a value to a global flow-engine variable' } },
                    icon: 'Variable',
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        required: ['name'],
                        properties: {
                            name: { type: 'string', title: 'Variable', ui: { component: 'input', type: 'text', placeholder: 'contador' } ,
                                i18n: { es: { 'title': 'Variable', 'placeholder': 'contador' }, en: { 'title': 'Variable', 'placeholder': 'counter' } },},
                            value: { type: 'string', title: 'Valor (admite {{expresiones}})', ui: { component: 'input', type: 'text', placeholder: 'contador + 1' } ,
                                i18n: { es: { 'title': 'Valor (admite {{expresiones}})', 'placeholder': 'contador + 1' }, en: { 'title': 'Value (supports {{expressions}})', 'placeholder': 'counter + 1' } },},
                            type: {
                                type: 'string', title: 'Tipo si es nueva', enum: ['num', 'bool', 'txt'], default: 'num',
                                ui: { component: 'select', options: [{ value: 'num', label: 'Número' }, { value: 'bool', label: 'Booleano' }, { value: 'txt', label: 'Texto' }] }
                            ,
                                i18n: { es: { 'title': 'Tipo si es nueva', 'options': { 'num': 'Número', 'bool': 'Booleano', 'txt': 'Texto' } }, en: { 'title': 'Type if new', 'options': { 'num': 'Number', 'bool': 'Boolean', 'txt': 'Text' } } },}
                        }
                    }
                },
                {
                    id: 'toggle-var',
                    name: 'Alternar variable',
                    description: 'Alterna una variable booleana (o 0/1, o vacío/«sí»)',
                    i18n: { es: { name: 'Alternar variable', description: 'Alterna una variable booleana (o 0/1, o vacío/«sí»)' }, en: { name: 'Toggle variable', description: 'Toggle a boolean variable (or 0/1, or empty/yes)' } },
                    icon: 'ToggleLeft',
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        required: ['name'],
                        properties: {
                            name: { type: 'string', title: 'Variable', ui: { component: 'input', type: 'text', placeholder: 'micSilenciado' } ,
                                i18n: { es: { 'title': 'Variable', 'placeholder': 'micSilenciado' }, en: { 'title': 'Variable', 'placeholder': 'micSilenciado' } },}
                        }
                    }
                },
                {
                    id: 'get-var',
                    name: 'Leer variable',
                    description: 'Devuelve el valor actual de una variable global',
                    i18n: { es: { name: 'Leer variable', description: 'Devuelve el valor actual de una variable global' }, en: { name: 'Read variable', description: 'Return the current value of a global variable' } },
                    icon: 'Eye',
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        required: ['name'],
                        properties: {
                            name: { type: 'string', title: 'Variable', ui: { component: 'input', type: 'text', placeholder: 'contador' } ,
                                i18n: { es: { 'title': 'Variable', 'placeholder': 'contador' }, en: { 'title': 'Variable', 'placeholder': 'counter' } },}
                        }
                    }
                },
                {
                    id: 'log',
                    name: 'Registrar',
                    description: 'Escribe una entrada en el registro del daemon',
                    i18n: { es: { name: 'Registrar', description: 'Escribe una entrada en el registro del daemon' }, en: { name: 'Log', description: 'Write an entry to the daemon log' } },
                    icon: 'ScrollText',
                    schema: {
                        type: 'object',
                        properties: {
                            level: {
                                type: 'string', title: 'Nivel', enum: ['info', 'warn', 'error'], default: 'info',
                                ui: { component: 'select', options: [{ value: 'info', label: 'Info' }, { value: 'warn', label: 'Aviso' }, { value: 'error', label: 'Error' }] }
                            ,
                                i18n: { es: { 'title': 'Nivel', 'options': { 'info': 'Info', 'warn': 'Aviso', 'error': 'Error' } }, en: { 'title': 'Level', 'options': { 'info': 'Info', 'warn': 'Warning', 'error': 'Error' } } },},
                            message: { type: 'string', title: 'Mensaje (admite {{expresiones}})', ui: { component: 'input', type: 'text', placeholder: 'hola {{contador}}' } ,
                                i18n: { es: { 'title': 'Mensaje (admite {{expresiones}})', 'placeholder': 'hola {{contador}}' }, en: { 'title': 'Message (supports {{expressions}})', 'placeholder': 'hello {{counter}}' } },}
                        }
                    }
                },
                {
                    id: 'counter',
                    name: 'Contador',
                    description: 'Contador persistente: suma, resta, fija o reinicia (visible en la tecla)',
                    i18n: { es: { name: 'Contador', description: 'Contador persistente: suma, resta, fija o reinicia (visible en la tecla)' }, en: { name: 'Counter', description: 'Persistent counter: add, subtract, set or reset (shown on the key)' } },
                    icon: 'Hash',
                    dynamic: true,
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        required: ['name'],
                        properties: {
                            name: { type: 'string', title: 'Variable', ui: { component: 'input', type: 'text', placeholder: 'contador' } ,
                                i18n: { es: { 'title': 'Variable', 'placeholder': 'contador' }, en: { 'title': 'Variable', 'placeholder': 'counter' } },},
                            op: {
                                type: 'string', title: 'Operación', enum: ['inc', 'dec', 'reset', 'set'], default: 'inc',
                                ui: { component: 'select', options: [{ value: 'inc', label: '+ Sumar' }, { value: 'dec', label: '− Restar' }, { value: 'reset', label: 'Reiniciar' }, { value: 'set', label: 'Fijar' }] }
                            ,
                                i18n: { es: { 'title': 'Operación', 'options': { 'inc': '+ Sumar', 'dec': '− Restar', 'reset': 'Reiniciar', 'set': 'Fijar' } }, en: { 'title': 'Operation', 'options': { 'inc': '+ Add', 'dec': '− Subtract', 'reset': 'Reset', 'set': 'Set' } } },},
                            step: {
                                type: 'number', title: 'Paso',
                                description: 'Cuánto suma/resta (por defecto 1)',
                                default: 1, minimum: 0,
                                ui: { component: 'input', type: 'number', min: 0, placeholder: '1' }
                            ,
                                i18n: { es: { 'title': 'Paso', 'description': 'Cuánto suma/resta (por defecto 1)', 'placeholder': '1' }, en: { 'title': 'Step', 'description': 'How much to add/subtract (default 1)', 'placeholder': '1' } },},
                            value: {
                                type: 'number', title: 'Valor',
                                description: 'Solo para "Fijar": nuevo valor (para "Reiniciar" es el valor inicial, por defecto 0)',
                                ui: { component: 'input', type: 'number', placeholder: '0' }
                            ,
                                i18n: { es: { 'title': 'Valor', 'description': 'Solo para "Fijar": nuevo valor (para "Reiniciar" es el valor inicial, por defecto 0)', 'placeholder': '0' }, en: { 'title': 'Value', 'description': 'Only for "Set": new value ("Reset" uses it as the initial value, default 0)', 'placeholder': '0' } },},
                            min: {
                                type: 'number', title: 'Mínimo',
                                description: 'Tope inferior opcional (se recorta)',
                                ui: { component: 'input', type: 'number', placeholder: '(sin tope)' }
                            ,
                                i18n: { es: { 'title': 'Mínimo', 'description': 'Tope inferior opcional (se recorta)', 'placeholder': '(sin tope)' }, en: { 'title': 'Minimum', 'description': 'Optional lower bound (clamped)', 'placeholder': '(no bound)' } },},
                            max: {
                                type: 'number', title: 'Máximo',
                                description: 'Tope superior opcional (se recorta)',
                                ui: { component: 'input', type: 'number', placeholder: '(sin tope)' }
                            ,
                                i18n: { es: { 'title': 'Máximo', 'description': 'Tope superior opcional (se recorta)', 'placeholder': '(sin tope)' }, en: { 'title': 'Maximum', 'description': 'Optional upper bound (clamped)', 'placeholder': '(no bound)' } },}
                        }
                    }
                },
                {
                    id: 'random',
                    name: 'Aleatorio',
                    description: 'Valor aleatorio entre mínimo y máximo (opcionalmente lo guarda en una variable visible)',
                    i18n: { es: { name: 'Aleatorio', description: 'Valor aleatorio entre mínimo y máximo (opcionalmente lo guarda en una variable visible)' }, en: { name: 'Random', description: 'Random value between min and max (optionally saved to a visible variable)' } },
                    icon: 'Dices',
                    dynamic: true,
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        properties: {
                            name: { type: 'string', title: 'Variable (opcional)', description: 'Si se indica, el valor se guarda y se muestra en la tecla', ui: { component: 'input', type: 'text', placeholder: 'dado' } ,
                                i18n: { es: { 'title': 'Variable (opcional)', 'description': 'Si se indica, el valor se guarda y se muestra en la tecla', 'placeholder': 'dado' }, en: { 'title': 'Variable (optional)', 'description': 'When given, the value is saved and shown on the key', 'placeholder': 'dice' } },},
                            min: {
                                type: 'number', title: 'Mínimo', default: 1,
                                ui: { component: 'input', type: 'number', placeholder: '1' }
                            ,
                                i18n: { es: { 'title': 'Mínimo', 'placeholder': '1' }, en: { 'title': 'Minimum', 'placeholder': '1' } },},
                            max: {
                                type: 'number', title: 'Máximo', default: 6,
                                ui: { component: 'input', type: 'number', placeholder: '6' }
                            ,
                                i18n: { es: { 'title': 'Máximo', 'placeholder': '6' }, en: { 'title': 'Maximum', 'placeholder': '6' } },},
                            integer: {
                                type: 'boolean', title: 'Entero', default: true,
                                description: 'Entero (por defecto) o decimal',
                                ui: { component: 'switch' }
                            ,
                                i18n: { es: { 'title': 'Entero', 'description': 'Entero (por defecto) o decimal' }, en: { 'title': 'Integer', 'description': 'Integer (default) or decimal' } },}
                        }
                    }
                },
                {
                    id: 'cycle',
                    name: 'Multi-estado',
                    description: 'Rota una variable por una lista de estados (visible en la tecla)',
                    i18n: { es: { name: 'Multi-estado', description: 'Rota una variable por una lista de estados (visible en la tecla)' }, en: { name: 'Multi-state', description: 'Rotate a variable through a list of states (shown on the key)' } },
                    icon: 'Repeat',
                    dynamic: true,
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        required: ['name', 'values'],
                        properties: {
                            name: { type: 'string', title: 'Variable', ui: { component: 'input', type: 'text', placeholder: 'escena' } ,
                                i18n: { es: { 'title': 'Variable', 'placeholder': 'escena' }, en: { 'title': 'Variable', 'placeholder': 'scene' } },},
                            values: {
                                type: 'array', title: 'Estados',
                                description: 'Lista de estados en orden (mín. 2, máx. 12). Pulsa para avanzar; largo para retroceder (pressType long).',
                                minItems: 2, maxItems: 12,
                                items: { type: 'string' },
                                ui: { component: 'list', addLabel: 'Añadir estado', placeholder: 'Añade al menos 2 estados' }
                            ,
                                i18n: { es: { 'title': 'Estados', 'description': 'Lista de estados en orden (mín. 2, máx. 12). Pulsa para avanzar; largo para retroceder (pressType long).', 'placeholder': 'Añade al menos 2 estados' }, en: { 'title': 'States', 'description': 'Ordered state list (2 to 12). Press to advance; long-press to go back (pressType long).', 'placeholder': 'Add at least 2 states' } },}
                        }
                    }
                }
            ]
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('wait', this.executeWait.bind(this))
        handlers.set('set-var', this.executeSetVar.bind(this))
        handlers.set('toggle-var', this.executeToggleVar.bind(this))
        handlers.set('get-var', this.executeGetVar.bind(this))
        handlers.set('log', this.executeLog.bind(this))
        handlers.set('counter', this.executeCounter.bind(this))
        handlers.set('random', this.executeRandom.bind(this))
        handlers.set('cycle', this.executeCycle.bind(this))
        return handlers
    }

    private async executeWait(params: any, _context: any): Promise<any> {
        const ms = Math.min(Math.max(0, Number(params?.ms ?? 1000) || 0), MAX_WAIT_MS)
        await new Promise((r) => setTimeout(r, ms))
        return { waitedMs: ms }
    }

    private async executeSetVar(params: any, _context: any): Promise<any> {
        const name = String(params?.name ?? '').trim()
        if (!name) throw new Error('flow.set-var requiere "name"')
        if (!this.hooks) throw new Error('flow.set-var sin motor de flujos (hooks no inyectados)')
        // El valor puede traer {{expresiones}}: el motor ya interpola los
        // parámetros string antes de llamar al handler, así que aquí llega
        // resuelto; si el hook no existe en global, setVar crea num/bool/txt.
        const existing = this.hooks.getVar(name)
        const type = existing?.type ?? (params?.type ?? 'num')
        const value = coerceVarValue(type, params?.value)
        this.hooks.setVar(name, value)
        return { name, value }
    }

    private async executeToggleVar(params: any, _context: any): Promise<any> {
        const name = String(params?.name ?? '').trim()
        if (!name) throw new Error('flow.toggle-var requiere "name"')
        if (!this.hooks) throw new Error('flow.toggle-var sin motor de flujos (hooks no inyectados)')
        const cur = this.hooks.getVar(name)?.value
        const next = typeof cur === 'boolean' ? !cur : typeof cur === 'number' ? (cur ? 0 : 1) : cur ? '' : 'sí'
        this.hooks.setVar(name, next)
        return { name, value: next }
    }

    private async executeGetVar(params: any, _context: any): Promise<any> {
        const name = String(params?.name ?? '').trim()
        if (!name) throw new Error('flow.get-var requiere "name"')
        if (!this.hooks) throw new Error('flow.get-var sin motor de flujos (hooks no inyectados)')
        const v = this.hooks.getVar(name)
        if (!v) throw new Error(`Variable desconocida «${name}»`)
        return { name, value: v.value, type: v.type }
    }

    private async executeLog(params: any, _context: any): Promise<any> {
        const level = ['info', 'warn', 'error'].includes(params?.level) ? params.level : 'info'
        // El motor ya interpoló {{...}} en los parámetros string.
        this.context.log(level, String(params?.message ?? ''), { flowAction: true })
        return { logged: true }
    }

    private validVarName(name: unknown): string {
        const n = String(name ?? '').trim()
        if (!n) throw new Error('flow.counter/random/cycle requieren "name" (texto no vacío).')
        if (n.length > 64) throw new Error('El "name" admite 64 caracteres como máximo.')
        return n
    }

    private numOr(value: unknown, fallback: number): number {
        const n = Number(value)
        return Number.isFinite(n) ? n : fallback
    }

    private clamp(v: number, min: unknown, max: unknown): number {
        let out = v
        if (typeof min === 'number' && Number.isFinite(min)) out = Math.max(min, out)
        if (typeof max === 'number' && Number.isFinite(max)) out = Math.min(max, out)
        return out
    }

    private widgetFor(name: string, value: unknown): { kind: string; value: string; label: string } {
        return { kind: 'text', value: String(value), label: name }
    }

    private async executeCounter(params: any, context: any): Promise<any> {
        const name = this.validVarName(params?.name)
        if (!this.hooks) throw new Error('flow.counter sin motor de flujos (hooks no inyectados)')
        const op = String(params?.op ?? 'inc')
        if (!['inc', 'dec', 'reset', 'set'].includes(op)) {
            throw new Error(`flow.counter: "op" debe ser inc | dec | reset | set (recibido "${op}").`)
        }
        const step = Math.abs(this.numOr(params?.step, 1))
        const cur = this.numOr(this.hooks.getVar(name)?.value, 0)
        let next: number
        if (op === 'set') {
            if (params?.value === undefined || params?.value === null || params?.value === '') {
                throw new Error('flow.counter con op "set" requiere "value" (número).')
            }
            next = this.numOr(params.value, 0)
        } else if (op === 'reset') {
            next = this.numOr(params?.value, 0)
        } else if (op === 'dec') {
            next = cur - (step || 1)
        } else {
            next = cur + (step || 1)
        }
        next = this.clamp(next, params?.min, params?.max)
        this.hooks.setVar(name, next)
        const pressType = (context as any)?.pressType
        this.context.log('info', `Contador "${name}" ${op}: ${cur} → ${next}`, { pressType })
        return { name, value: next, previous: cur, op, widget: this.widgetFor(name, next) }
    }

    private async executeRandom(params: any, _context: any): Promise<any> {
        const rawName = typeof params?.name === 'string' && params.name.trim() ? params.name.trim() : null
        if (rawName && rawName.length > 64) throw new Error('El "name" admite 64 caracteres como máximo.')
        let min = this.numOr(params?.min, 1)
        let max = this.numOr(params?.max, 6)
        if (min > max) [min, max] = [max, min]
        const integer = params?.integer !== false
        const value = integer
            ? Math.floor(Math.random() * (Math.floor(max) - Math.ceil(min) + 1)) + Math.ceil(min)
            : Math.random() * (max - min) + min
        if (rawName) {
            if (!this.hooks) throw new Error('flow.random con "name" sin motor de flujos (hooks no inyectados)')
            this.hooks.setVar(rawName, value)
            return { name: rawName, value, min, max, widget: this.widgetFor(rawName, value) }
        }
        return { value, min, max }
    }

    private async executeCycle(params: any, context: any): Promise<any> {
        const name = this.validVarName(params?.name)
        if (!this.hooks) throw new Error('flow.cycle sin motor de flujos (hooks no inyectados)')
        const values = params?.values
        if (!Array.isArray(values) || values.length < 2 || values.length > 12) {
            throw new Error('flow.cycle requiere "values": array con entre 2 y 12 estados (strings no vacíos).')
        }
        const clean: string[] = values.map((v) => String(v ?? '').trim()).filter((v) => v.length > 0)
        if (clean.length < 2) throw new Error('flow.cycle: al menos 2 estados no vacíos.')
        const cur = this.hooks.getVar(name)?.value
        const curIdx = clean.indexOf(String(cur ?? ''))
        // pressType long = retrocede (convención §14.2: pulsación larga = acción secundaria).
        const backward = (context as any)?.pressType === 'long'
        const nextIdx = curIdx === -1 ? 0 : (curIdx + (backward ? -1 : 1) + clean.length) % clean.length
        const next = clean[nextIdx]
        this.hooks.setVar(name, next)
        return {
            name,
            value: next,
            index: nextIdx,
            previous: curIdx === -1 ? null : clean[curIdx],
            values: clean,
            direction: backward ? 'back' : 'forward',
            widget: this.widgetFor(name, next),
            state: next,
        }
    }

    public dispose(): void {
        // Sin recursos persistentes
    }
}
