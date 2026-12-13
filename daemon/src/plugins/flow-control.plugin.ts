/**
 * Native Flow Plugin — primitivas del motor de flujos usables también como
 * acciones sueltas (`data.actions`) y en secuencias legacy:
 * wait, wait-until, if-else, loop, try-catch, set-var, toggle-var, get-var, log.
 *
 * Las escrituras de variables pasan por los hooks del ActionRunner para que
 * disparen automatizaciones `var` y el broadcast `var.changed`.
 */

import { baseEnv, ev } from '../flow/expressions'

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
    listVars?(): Array<{ name: string; type: string; value: any }>;
}

export type FlowActionExecutor = (action: { type: string; parameters?: Record<string, any> }, context: any) => Promise<any>;

const MAX_LOOP = 100;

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
    private executor: FlowActionExecutor | null = null

    constructor(context: PluginContext) {
        this.context = context
    }

    public setVarHooks(hooks: FlowVarHooks): void {
        this.hooks = hooks
    }

    public setActionExecutor(executor: FlowActionExecutor): void {
        this.executor = executor
    }

    private env(): Record<string, any> {
        const vars: Array<{ n: string; v: any }> = []
        try {
            const list = this.hooks?.listVars?.() ?? []
            for (const v of list) vars.push({ n: v.name, v: v.value })
        } catch { /* sin vars: entorno vacío */ }
        return baseEnv(vars) as unknown as Record<string, any>
    }

    private evalCond(cond: string): boolean {
        return !!ev(String(cond), this.env() as any)
    }

    private normalizeSteps(raw: unknown): Array<{ type: string; parameters?: Record<string, any> }> {
        if (!Array.isArray(raw)) return []
        return raw
            .filter((s) => s && typeof (s as any).type === 'string' && (s as any).type.length > 0)
            .slice(0, 50)
            .map((s: any) => ({ type: s.type, parameters: s.parameters ?? s.params ?? {} }))
    }

    private async runSteps(steps: Array<{ type: string; parameters?: Record<string, any> }>, context: any, label: string): Promise<any[]> {
        if (!this.executor) throw new Error(`${label} requiere executor (setActionExecutor).`)
        const out: any[] = []
        for (let i = 0; i < steps.length; i++) {
            out.push(await this.executor({ type: steps[i].type, parameters: steps[i].parameters ?? {} }, context))
        }
        return out
    }

    public getManifest() {
        return {
            id: 'flow',
            name: 'Flujos',
            version: '1.1.0',
            description: 'Primitivas del motor de flujos: esperas, variables, ramas, bucles y registro',
            i18n: { es: { name: 'Flujos', description: 'Primitivas del motor de flujos: esperas, variables y registro' }, en: { name: 'Flows', description: 'Flow-engine primitives: waits, variables and logging' } },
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
                    id: 'if-else',
                    name: 'Si / si no',
                    description: 'Ejecuta una rama u otra según una condición ({{expresiones}} sobre variables)',
                    i18n: { es: { name: 'Si / si no', description: 'Ejecuta una rama u otra según una condición ({{expresiones}} sobre variables)' }, en: { name: 'If / else', description: 'Run one branch or the other based on a condition ({{expressions}} over variables)' } },
                    icon: 'GitBranch',
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        required: ['cond'],
                        properties: {
                            cond: { type: 'string', title: 'Condición', description: 'Expresión sobre variables (ej. contador > 3)', ui: { component: 'input', type: 'text', placeholder: 'contador > 3' } ,
                                i18n: { es: { 'title': 'Condición', 'description': 'Expresión sobre variables (ej. contador > 3)', 'placeholder': 'contador > 3' }, en: { 'title': 'Condition', 'description': 'Expression over variables (e.g. counter > 3)', 'placeholder': 'counter > 3' } },},
                            then: { type: 'array', title: 'Rama sí', description: 'Acciones si la condición es cierta (lista de {type, parameters})', items: { type: 'object' }, ui: { component: 'textarea', placeholder: '[{"type":"notify.show"}]' } ,
                                i18n: { es: { 'title': 'Rama sí', 'description': 'Acciones si la condición es cierta (lista de {type, parameters})', 'placeholder': '[{"type":"notify.show"}]' }, en: { 'title': 'Then branch', 'description': 'Actions if the condition is true (list of {type, parameters})', 'placeholder': '[{"type":"notify.show"}]' } },},
                            else: { type: 'array', title: 'Rama no', description: 'Acciones si la condición es falsa (lista de {type, parameters})', items: { type: 'object' }, ui: { component: 'textarea', placeholder: '[{"type":"notify.show"}]' } ,
                                i18n: { es: { 'title': 'Rama no', 'description': 'Acciones si la condición es falsa (lista de {type, parameters})', 'placeholder': '[{"type":"notify.show"}]' }, en: { 'title': 'Else branch', 'description': 'Actions if the condition is false (list of {type, parameters})', 'placeholder': '[{"type":"notify.show"}]' } },}
                        }
                    }
                },
                {
                    id: 'wait-until',
                    name: 'Esperar hasta',
                    description: 'Espera hasta que una condición sea cierta o se agote el tiempo máximo',
                    i18n: { es: { name: 'Esperar hasta', description: 'Espera hasta que una condición sea cierta o se agote el tiempo máximo' }, en: { name: 'Wait until', description: 'Wait until a condition is true or the timeout expires' } },
                    icon: 'Hourglass',
                    schema: {
                        type: 'object',
                        required: ['cond'],
                        properties: {
                            cond: { type: 'string', title: 'Condición', description: 'Expresión sobre variables (ej. micSilenciado == false)', ui: { component: 'input', type: 'text', placeholder: 'micSilenciado == false' } ,
                                i18n: { es: { 'title': 'Condición', 'description': 'Expresión sobre variables (ej. micSilenciado == false)', 'placeholder': 'micSilenciado == false' }, en: { 'title': 'Condition', 'description': 'Expression over variables (e.g. micMuted == false)', 'placeholder': 'micMuted == false' } },},
                            timeoutMs: { type: 'number', title: 'Tiempo máximo (ms)', description: 'Tiempo máximo de espera (0-120000)', default: 10000, minimum: 0, maximum: MAX_WAIT_MS, ui: { component: 'input', type: 'number', min: 0, max: MAX_WAIT_MS, placeholder: '10000' } ,
                                i18n: { es: { 'title': 'Tiempo máximo (ms)', 'description': 'Tiempo máximo de espera (0-120000)', 'placeholder': '10000' }, en: { 'title': 'Timeout (ms)', 'description': 'Max wait time (0-120000)', 'placeholder': '10000' } },},
                            pollMs: { type: 'number', title: 'Intervalo (ms)', description: 'Cada cuánto se reevalúa la condición (10-5000)', default: 100, minimum: 10, maximum: 5000, ui: { component: 'input', type: 'number', min: 10, max: 5000, placeholder: '100' } ,
                                i18n: { es: { 'title': 'Intervalo (ms)', 'description': 'Cada cuánto se reevalúa la condición (10-5000)', 'placeholder': '100' }, en: { 'title': 'Poll interval (ms)', 'description': 'How often the condition is re-evaluated (10-5000)', 'placeholder': '100' } },}
                        }
                    }
                },
                {
                    id: 'loop',
                    name: 'Repetir',
                    description: 'Repite una lista de acciones N veces o mientras una condición sea cierta',
                    i18n: { es: { name: 'Repetir', description: 'Repite una lista de acciones N veces o mientras una condición sea cierta' }, en: { name: 'Loop', description: 'Repeat a list of actions N times or while a condition holds' } },
                    icon: 'Repeat',
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        properties: {
                            count: { type: 'number', title: 'Repeticiones', description: 'N veces (0-100). Si se omite se usa "while".', minimum: 0, maximum: MAX_LOOP, ui: { component: 'input', type: 'number', min: 0, max: MAX_LOOP, placeholder: '3' } ,
                                i18n: { es: { 'title': 'Repeticiones', 'description': 'N veces (0-100). Si se omite se usa "while".', 'placeholder': '3' }, en: { 'title': 'Iterations', 'description': 'N times (0-100). If omitted "while" is used.', 'placeholder': '3' } },},
                            while: { type: 'string', title: 'Mientras', description: 'Condición de continuación (alternativa a "count")', ui: { component: 'input', type: 'text', placeholder: 'contador < 5' } ,
                                i18n: { es: { 'title': 'Mientras', 'description': 'Condición de continuación (alternativa a "count")', 'placeholder': 'contador < 5' }, en: { 'title': 'While', 'description': 'Continuation condition (alternative to "count")', 'placeholder': 'counter < 5' } },},
                            actions: { type: 'array', title: 'Acciones', description: 'Lista de acciones a repetir ({type, parameters})', items: { type: 'object' }, ui: { component: 'textarea', placeholder: '[{"type":"flow.toggle-var"}]' } ,
                                i18n: { es: { 'title': 'Acciones', 'description': 'Lista de acciones a repetir ({type, parameters})', 'placeholder': '[{"type":"flow.toggle-var"}]' }, en: { 'title': 'Actions', 'description': 'List of actions to repeat ({type, parameters})', 'placeholder': '[{"type":"flow.toggle-var"}]' } },},
                            delayMs: { type: 'number', title: 'Pausa entre vueltas (ms)', default: 0, minimum: 0, maximum: 60000, ui: { component: 'input', type: 'number', min: 0, max: 60000, placeholder: '0' } ,
                                i18n: { es: { 'title': 'Pausa entre vueltas (ms)', 'placeholder': '0' }, en: { 'title': 'Delay between iterations (ms)', 'placeholder': '0' } },}
                        }
                    }
                },
                {
                    id: 'try-catch',
                    name: 'Intentar / capturar',
                    description: 'Ejecuta unas acciones y, si alguna falla, ejecuta las de captura',
                    i18n: { es: { name: 'Intentar / capturar', description: 'Ejecuta unas acciones y, si alguna falla, ejecuta las de captura' }, en: { name: 'Try / catch', description: 'Run some actions and, if one fails, run the catch ones' } },
                    icon: 'ShieldAlert',
                    surface: 'control',
                    component: 'workflow-control',
                    schema: {
                        type: 'object',
                        properties: {
                            tryActions: { type: 'array', title: 'Intentar', description: 'Acciones a intentar ({type, parameters})', items: { type: 'object' }, ui: { component: 'textarea', placeholder: '[{"type":"obs.scene"}]' } ,
                                i18n: { es: { 'title': 'Intentar', 'description': 'Acciones a intentar ({type, parameters})', 'placeholder': '[{"type":"obs.scene"}]' }, en: { 'title': 'Try', 'description': 'Actions to try ({type, parameters})', 'placeholder': '[{"type":"obs.scene"}]' } },},
                            catchActions: { type: 'array', title: 'Si falla', description: 'Acciones de captura ({type, parameters})', items: { type: 'object' }, ui: { component: 'textarea', placeholder: '[{"type":"flow.log"}]' } ,
                                i18n: { es: { 'title': 'Si falla', 'description': 'Acciones de captura ({type, parameters})', 'placeholder': '[{"type":"flow.log"}]' }, en: { 'title': 'On error', 'description': 'Catch actions ({type, parameters})', 'placeholder': '[{"type":"flow.log"}]' } },}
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
                }
            ]
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('wait', this.executeWait.bind(this))
        handlers.set('if-else', this.executeIfElse.bind(this))
        handlers.set('wait-until', this.executeWaitUntil.bind(this))
        handlers.set('loop', this.executeLoop.bind(this))
        handlers.set('try-catch', this.executeTryCatch.bind(this))
        handlers.set('set-var', this.executeSetVar.bind(this))
        handlers.set('toggle-var', this.executeToggleVar.bind(this))
        handlers.set('get-var', this.executeGetVar.bind(this))
        handlers.set('log', this.executeLog.bind(this))
        return handlers
    }

    private async executeWait(params: any, _context: any): Promise<any> {
        const ms = Math.min(Math.max(0, Number(params?.ms ?? 1000) || 0), MAX_WAIT_MS)
        await new Promise((r) => setTimeout(r, ms))
        return { waitedMs: ms }
    }

    private async executeIfElse(params: any, context: any): Promise<any> {
        const cond = String(params?.cond ?? '').trim()
        if (!cond) throw new Error('flow.if-else requiere "cond" (ej. contador > 3)')
        let ok: boolean
        try {
            ok = this.evalCond(cond)
        } catch (e) {
            throw new Error(`flow.if-else: condición inválida «${cond}»: ${(e as Error).message}`)
        }
        const branch = this.normalizeSteps(ok ? params?.then : params?.else)
        const results = await this.runSteps(branch, context, 'flow.if-else')
        return { cond, taken: ok ? 'then' : 'else', executed: branch.length, results }
    }

    private async executeWaitUntil(params: any, _context: any): Promise<any> {
        const cond = String(params?.cond ?? '').trim()
        if (!cond) throw new Error('flow.wait-until requiere "cond" (ej. micSilenciado == false)')
        const timeoutMs = Math.min(Math.max(0, Number(params?.timeoutMs ?? 10000) || 0), MAX_WAIT_MS)
        const pollMs = Math.min(Math.max(10, Number(params?.pollMs ?? 100) || 100), 5000)
        const started = Date.now()
        for (;;) {
            let ok: boolean
            try {
                ok = this.evalCond(cond)
            } catch (e) {
                throw new Error(`flow.wait-until: condición inválida «${cond}»: ${(e as Error).message}`)
            }
            if (ok) return { cond, met: true, waitedMs: Date.now() - started }
            if (Date.now() - started >= timeoutMs) {
                throw new Error(`flow.wait-until: condición no cumplida en ${timeoutMs} ms`)
            }
            await new Promise((r) => setTimeout(r, pollMs))
        }
    }

    private async executeLoop(params: any, context: any): Promise<any> {
        const steps = this.normalizeSteps(params?.actions)
        if (!steps.length) throw new Error('flow.loop requiere "actions" (lista no vacía de {type, parameters})')
        const delayMs = Math.min(Math.max(0, Number(params?.delayMs ?? 0) || 0), 60000)
        const results: any[] = []
        if (params?.count !== undefined && params?.count !== null && String(params.count).trim() !== '') {
            const count = Math.min(Math.max(0, Math.floor(Number(params.count))), MAX_LOOP)
            if (!Number.isFinite(count)) throw new Error('flow.loop: "count" debe ser un número entre 0 y 100')
            for (let k = 0; k < count; k++) {
                results.push(...await this.runSteps(steps, { ...context, iteration: k }, 'flow.loop'))
                if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
            }
            return { mode: 'count', count, executed: results.length, results }
        }
        const whileCond = String(params?.while ?? '').trim()
        if (!whileCond) throw new Error('flow.loop requiere "count" o "while"')
        let guard = 0
        for (;;) {
            if (guard++ >= MAX_LOOP) throw new Error('flow.loop: límite de 100 iteraciones superado')
            let cond: boolean
            try {
                cond = this.evalCond(whileCond)
            } catch (e) {
                throw new Error(`flow.loop: condición inválida «${whileCond}»: ${(e as Error).message}`)
            }
            if (!cond) break
            results.push(...await this.runSteps(steps, { ...context, iteration: guard - 1 }, 'flow.loop'))
            if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
        }
        return { mode: 'while', while: whileCond, iterations: guard - 1, executed: results.length, results }
    }

    private async executeTryCatch(params: any, context: any): Promise<any> {
        const attempt = this.normalizeSteps(params?.tryActions ?? params?.try)
        if (!attempt.length) throw new Error('flow.try-catch requiere "tryActions" (lista no vacía de {type, parameters})')
        if (!this.executor) throw new Error('flow.try-catch requiere executor (setActionExecutor).')
        const results: any[] = []
        try {
            for (const s of attempt) {
                results.push(await this.executor({ type: s.type, parameters: s.parameters ?? {} }, context))
            }
            return { taken: 'try', executed: results.length, results }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            const handler = this.normalizeSteps(params?.catchActions ?? params?.catch ?? params?.else)
            const caught: any[] = []
            for (const s of handler) {
                caught.push(await this.executor!({ type: s.type, parameters: s.parameters ?? {} }, { ...context, catchError: message }))
            }
            return { taken: 'catch', error: message, attempted: results.length, executed: caught.length, results, caught }
        }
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

    public dispose(): void {
        // Sin recursos persistentes
    }
}
