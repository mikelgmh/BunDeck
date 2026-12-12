export interface ProfileData {
    id: string
    name: string
    created_at: number
    updated_at: number
    data: any
}

export interface PageData {
    id: string
    profile_id: string
    name: string
    order_idx: number
    is_folder: number // 1 = folder, 0 = page
    /** Carpeta padre (NULL = raíz). */
    parent_id?: string | null
    /** Tamaño propio de la página (NULL = hereda del perfil). */
    grid_cols?: number | null
    /** Tamaño propio de la página (NULL = hereda del perfil). */
    grid_rows?: number | null
    data: any
}

export interface ButtonEntity {
    id: string
    page_id: string
    position: number
    data: ButtonData
    /** Geometría GridStack (Fase 1 daemon). NULL/undefined = legacy por position. */
    x?: number | null
    y?: number | null
    w?: number | null
    h?: number | null
    widget_type?: string | null
    parent_widget_id?: string | null
}

export interface ButtonData {
    label: string
    textTop?: string
    textBottom?: string
    fontSize?: number
    emoji: string
    icon?: string
    /** Imagen personalizada de la tecla (URL `/assets/…`, normalizada por el daemon). */
    iconImage?: string
    backgroundColor: string
    /** Color de fuente e icono (`#rrggbb`). */
    textColor: string
    /** Relieve/sombra en los textos de la tecla. */
    textRelief?: boolean
    /** Velocidad del marquee (segundos por vuelta, 2–30). Ausente = defecto (8 s). */
    marqueeSpeed?: number
    actions: ActionConfig[]
    /** Listas por tipo de pulsación (Fase B). `actions[]` legacy = click. */
    pressActions?: {
      click?: ActionConfig[]
      double?: ActionConfig[]
      triple?: ActionConfig[]
      long?: ActionConfig[]
    }
    backgroundImage?: string
    showTitle?: boolean
    mode?: 'seq' | 'par' | 'alt'
    rules?: KeyRule[]
    looks?: KeyLook[]
    /** Variable numérica que gobierna los N estados (`variable == i`). */
    stateVar?: string
}

export interface ActionConfig {
    id: string
    type: string
    pluginId?: string | null
    parameters: Record<string, any>
}

/** Regla de tecla: disparador + condición + ramas entonces/si-no. */
export interface KeyRule {
    id: string
    on: boolean
    when: 'press' | 'long' | 'double' | 'triple' | 'load' | 'timer' | 'var'
    every?: number
    vn?: string
    cond?: string
    then: ActionConfig[]
    else: ActionConfig[]
}

/** Apariencia condicional: la primera condición que se cumple manda. */
export interface KeyLook {
    cond: string
    t?: string
    /** Texto superior alternativo (string = override, ausente = hereda base). */
    tt?: string
    /** Texto inferior alternativo (string = override, ausente = hereda base). */
    tb?: string
    i?: string
    c?: number | string | null
    bg?: number | string
    /** Tamaño de fuente alternativo (número = override, null/ausente = hereda). */
    fs?: number | null
    /** Relieve alternativo (boolean = override, null/ausente = hereda). */
    sh?: boolean | null
}

/** Variable global usable en condiciones y textos {{nombre}}. */
export interface VarDef {
    n: string
    t: 'num' | 'txt' | 'bool'
    v: number | string | boolean
}

export type ActionType = string
