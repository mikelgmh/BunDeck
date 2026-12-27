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
    /** Parent folder (NULL = root). */
    parent_id?: string | null
    /** Page's own size (NULL = inherits from the profile). */
    grid_cols?: number | null
    /** Page's own size (NULL = inherits from the profile). */
    grid_rows?: number | null
    data: any
}

export interface ButtonEntity {
    id: string
    page_id: string
    position: number
    data: ButtonData
    /** GridStack geometry (daemon Phase 1). NULL/undefined = legacy by position. */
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
    /** Custom key image (URL `/assets/...`, normalized by the daemon). */
    iconImage?: string
    backgroundColor: string
    /** Font and icon color (`#rrggbb`). */
    textColor: string
    /** Emboss/shadow on key texts. */
    textRelief?: boolean
    /** Marquee speed (seconds per lap, 2-30). Absent = default (8 s). */
    marqueeSpeed?: number
    actions: ActionConfig[]
    /** Lists by press type (Phase B). Legacy `actions[]` = click. */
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
    /** Numeric variable governing the N states (`variable == i`). */
    stateVar?: string
}

export interface ActionConfig {
    id: string
    type: string
    pluginId?: string | null
    parameters: Record<string, any>
}

/** Key rule: trigger + condition + then/else branches. */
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

/** Conditional appearance: the first fulfilled condition rules. */
export interface KeyLook {
    cond: string
    t?: string
    /** Alternative top text (string = override, absent = inherits base). */
    tt?: string
    /** Alternative bottom text (string = override, absent = inherits base). */
    tb?: string
    i?: string
    c?: number | string | null
    bg?: number | string
    /** Alternative font size (number = override, null/absent = inherits). */
    fs?: number | null
    /** Alternative emboss (boolean = override, null/absent = inherits). */
    sh?: boolean | null
}

/** Global variable usable in conditions and {{name}} texts. */
export interface VarDef {
    n: string
    t: 'num' | 'txt' | 'bool'
    v: number | string | boolean
}

export type ActionType = string
