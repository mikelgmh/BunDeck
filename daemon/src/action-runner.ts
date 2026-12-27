import { v4 as uuidv4 } from 'uuid';
import { PluginLoader } from './plugin-loader';
import { DatabaseService } from './db';
import {
  MultimediaPlugin,
  ShellPlugin,
  HttpPlugin,
  UtilityPlugin,
  HotkeyPlugin,
  TypeTextPlugin,
  InputMacroPlugin,
  OpenAppPlugin,
  PagePlugin,
  BrowserPlugin,
  PCVitalsPlugin,
  ObsPlugin,
  HomeAssistantPlugin,
  SpotifyPlugin,
  DiscordPlugin,
  TwitchPlugin,
  YoutubePlugin,
  SoundboardPlugin,
  VoicemodPlugin,
  VoicemeeterPlugin,
  ShadowplayPlugin,
  WebcamPlugin,
  PhotoshopPlugin,
  PremierePlugin,
  DavinciPlugin,
  BlenderPlugin,
  MidiOscPlugin,
  SteamPlugin,
  MinecraftPlugin,
  HueExtraPlugin,
  WledPlugin,
  NanoleafPlugin,
  ShellyPlugin,
  GoveePlugin,
  TuyaPlugin,
  TapoPlugin,
  AudioMixerPlugin,
  WindowManagerPlugin,
  MeetingsPlugin,
  SlackPlugin,
  CalendarPlugin,
  TimerPlugin,
  ClipboardPlugin,
  MultiactionPlugin,
  ProfileAutoPlugin,
  WeatherPlugin,
  EmailPlugin,
  NotifyPlugin,
  VoicePlugin,
  FlowControlPlugin,
  PresenterPlugin,
  OfficeCapturePlugin,
  StreamingExtraPlugin,
  KeylightPlugin,
  MqttGenericPlugin,
  DockerDevPlugin,
  LaunchersExtraPlugin,
  AiQuickPlugin,
  DiceShoutoutPlugin,
  SimhubTelemetryPlugin,
  VtuberStudioPlugin,
  VlcProPlugin,
  TelegramBotPlugin,
  SystemPowerPlugin,
  DisplayPlugin,
  NetPlugin,
  PushToTalkPlugin,
  type NativePlugin
} from './plugins';
import { PluginSandbox } from './plugin-system/sandbox';
import { isSafeModeEnabled, isGatedActionType } from './e2e-safe';
import { VariableStore, getVariableStore } from './variables/store';
import {
  FlowEngine,
  FlowStore,
  AutomationManager,
  buttonDataToNodes,
  encoderDataToNodes,
  legacyActionToNode,
  type Automation,
  type FlowContext,
  type FlowNode,
  type FlowScript,
  type FlowVar,
  type PressType,
} from './flow';

export interface ActionDescriptor {
  id?: string;
  type: string;
  name?: string;
  parameters?: Record<string, any>;
  cooldown?: number;
  timeout?: number;
}

export interface ActionContext {
  buttonId?: string;
  pageId?: string;
  profileId?: string;
  userId?: string;
  timestamp: number;
  pressType?: 'short' | 'long' | 'double' | 'triple' | 'touch-start' | 'touch-end';
}

export interface ActionResult {
  success: boolean;
  result?: any;
  error?: string;
  duration: number;
}

interface PressActionLeaf {
  actionType: string;
  actionId: string | null;
  success: boolean;
  error?: string;
}

/**
 * Flattens the engine's (nodes, results) into executable leaves for press logs.
 * Walks sequence/if/switch/repeat/script/parallel; `action` leaves
 * keep their type, and set-var/toggle-var/log map to their original `local.*`
 * ones. Structural `wait`s produce no row. Without `parameters`:
 * they never leave here toward the DB.
 */
function flattenPressActionLeaves(
  nodes: FlowNode[],
  results: Array<{ kind: string; type?: string; success: boolean; error?: string; result?: any }>,
): PressActionLeaf[] {
  const out: PressActionLeaf[] = [];
  const push = (node: any, r: any) => {
    if (!r || typeof r !== 'object') return;
    if (r.kind === 'action' || node?.kind === 'action') {
      const t = String(node?.type ?? r?.type ?? '');
      if (t) out.push({ actionType: t, actionId: node?.id ?? null, success: r.success !== false, error: r.error });
      return;
    }
    if (node?.kind === 'set-var') {
      out.push({ actionType: 'local.set-var', actionId: node?.id ?? null, success: r.success !== false, error: (r as any).error });
      return;
    }
    if (node?.kind === 'toggle-var') {
      out.push({ actionType: 'local.toggle-var', actionId: node?.id ?? null, success: r.success !== false, error: (r as any).error });
      return;
    }
    if (node?.kind === 'log') {
      out.push({ actionType: 'local.toast', actionId: node?.id ?? null, success: r.success !== false, error: (r as any).error });
      return;
    }
    if (node?.kind === 'wait') return; // structural delay, not an action
    // Contenedores: sequence/if/switch/repeat/try/script/parallel.
    const subResults: any[] = Array.isArray(r?.result?.results)
      ? r.result.results
      : Array.isArray(r?.result?.caught)
        ? [...(r.result.results ?? []), ...r.result.caught]
        : Array.isArray(r?.result?.branches)
        ? (r.result.branches as Array<{ results?: any[] }>).flatMap((b) => b?.results ?? [])
        : [];
    const subNodes: any[] = Array.isArray(node?.nodes)
      ? node.nodes
      : Array.isArray(node?.branches)
        ? (node.branches as any[][]).flat()
        : [];
    if (!subResults.length) return;
    subResults.forEach((sub, i) => push(subNodes[i], sub));
  };
  results.forEach((r, i) => push((nodes as any[])[i], r));
  return out;
}

export class ActionRunner {
  private pluginLoader: PluginLoader;
  private db: DatabaseService;
  private runningActions: Map<string, Promise<ActionResult>> = new Map();
  private actionHandlers: Map<string, Function> = new Map();
  private lastExecution: Map<string, number> = new Map();
  private nativePlugins: NativePlugin[] = [];
  private sandbox = new PluginSandbox();
  /**
   * SHARED variable store (singleton): the runner, the API and the WS
   * must see the same cache; with a private instance, reads from the
   * other side went stale and writes were even lost (`changed`
   * computed against an old value). It is resolved lazily so as not to tie
   * the construction order to the server's `setVariableStore`.
   */
  private get varStore(): VariableStore {
    return getVariableStore();
  }
  private flowStore: FlowStore;
  private flowEngine: FlowEngine;
  private automationManager: AutomationManager;
  private altIndex = new Map<string, number>();
  private flowsReady = false;

  constructor(pluginLoader: PluginLoader) {
    this.pluginLoader = pluginLoader;
    this.db = new DatabaseService();
    // Wire loader -> runner for external plugins (avoids double registration) — optional for tests with a mock
    if (typeof (this.pluginLoader as any).setActionCallbacks === 'function') {
      (this.pluginLoader as any).setActionCallbacks(
        (fullId: string, handler: Function) => this.registerAction(fullId, handler),
        (fullId: string) => this.actionHandlers.delete(fullId)
      );
    }
    this.flowStore = new FlowStore(this.db);
    this.flowEngine = new FlowEngine({
      executeAction: (a, c) => this.executeAction(a as ActionDescriptor, c as ActionContext),
      getVar: (name) => this.getFlowVar(name) ?? undefined,
      setVar: (name, value) => this.setFlowVar(name, value),
      listVars: () => this.listFlowVars(),
      getScript: (id) => this.flowStore.getScript(id),
      log: (level, message, meta) => { this.db.addLog({ level, message, meta, ts: Date.now() }); },
      emit: (event, payload) => this.emitFlowEvent(event, payload),
    });
    this.automationManager = new AutomationManager({
      execute: (nodes, ctx, opts) => this.runFlowNodes('automation', opts?.runLabel ?? 'automation', nodes, ctx, opts),
      log: (level, message, meta) => { this.db.addLog({ level, message, meta, ts: Date.now() }); },
      emit: (event, payload) => this.emitFlowEvent(event, payload),
    });
    this.loadNativePlugins();
    this.setupBuiltInActions();
  }

  /** Emits a flow event over WS (best-effort, no WS in tests). */
  private emitFlowEvent(event: string, payload: any): void {
    try {
      (globalThis as any).__bundeckWs?.broadcast?.(event, payload);
    } catch { /* best-effort */ }
  }

  /** Per-plugin context: log + namespaced general settings (plugin.<id>.<key>). */
  private makePluginContext(pluginId: string) {
    return {
      log: (level: string, message: string, meta?: any) => {
        this.db.addLog({ level, message, meta, ts: Date.now() });
      },
      getSetting: (key: string): string | null => {
        return this.db.getSetting(`plugin.${pluginId}.${key}`);
      },
      setSetting: (key: string, value: string): void => {
        this.db.setSetting(`plugin.${pluginId}.${key}`, String(value));
      },
      deleteSetting: (key: string): void => {
        this.db.deleteSetting(`plugin.${pluginId}.${key}`);
      },
    };
  }

  private loadNativePlugins() {
    console.log('🔌 Loading native plugins...');

    // Load all native plugins (each with its own context and settings)
    const multimediaPlugin = new MultimediaPlugin(this.makePluginContext('multimedia'));
    const shellPlugin = new ShellPlugin(this.makePluginContext('shell'));
    const httpPlugin = new HttpPlugin(this.makePluginContext('http'));
    const utilityPlugin = new UtilityPlugin(this.makePluginContext('utility'));
    const hotkeyPlugin = new HotkeyPlugin(this.makePluginContext('hotkey'));
    const typeTextPlugin = new TypeTextPlugin(this.makePluginContext('type-text'));
    const inputMacroPlugin = new InputMacroPlugin(this.makePluginContext('input-macro'));
    const openAppPlugin = new OpenAppPlugin(this.makePluginContext('open-app'));
    const pagePlugin = new PagePlugin(this.makePluginContext('page'));
    const browserPlugin = new BrowserPlugin(this.makePluginContext('browser'));
    const pcVitalsPlugin = new PCVitalsPlugin(this.makePluginContext('pc-vitals'));
    const obsPlugin = new ObsPlugin(this.makePluginContext('obs'));
    const homeAssistantPlugin = new HomeAssistantPlugin(this.makePluginContext('homeassistant'));
    const spotifyPlugin = new SpotifyPlugin(this.makePluginContext('spotify'));
    const discordPlugin = new DiscordPlugin(this.makePluginContext('discord'));
    const twitchPlugin = new TwitchPlugin(this.makePluginContext('twitch'));
    const youtubePlugin = new YoutubePlugin(this.makePluginContext('youtube'));
    const soundboardPlugin = new SoundboardPlugin(this.makePluginContext('soundboard'));
    const voicemodPlugin = new VoicemodPlugin(this.makePluginContext('voicemod'));
    const voicemeeterPlugin = new VoicemeeterPlugin(this.makePluginContext('voicemeeter'));
    const shadowplayPlugin = new ShadowplayPlugin(this.makePluginContext('shadowplay'));
    const webcamPlugin = new WebcamPlugin(this.makePluginContext('webcam'));
    const photoshopPlugin = new PhotoshopPlugin(this.makePluginContext('photoshop'));
    const premierePlugin = new PremierePlugin(this.makePluginContext('premiere'));
    const davinciPlugin = new DavinciPlugin(this.makePluginContext('davinci'));
    const blenderPlugin = new BlenderPlugin(this.makePluginContext('blender'));
    const midiOscPlugin = new MidiOscPlugin(this.makePluginContext('midi-osc'));
    const steamPlugin = new SteamPlugin(this.makePluginContext('steam'));
    const minecraftPlugin = new MinecraftPlugin(this.makePluginContext('minecraft'));
    const hueExtraPlugin = new HueExtraPlugin(this.makePluginContext('hue-extra'));
    const wledPlugin = new WledPlugin(this.makePluginContext('wled'));
    const nanoleafPlugin = new NanoleafPlugin(this.makePluginContext('nanoleaf'));
    const shellyPlugin = new ShellyPlugin(this.makePluginContext('shelly'));
    const goveePlugin = new GoveePlugin(this.makePluginContext('govee'));
    const tuyaPlugin = new TuyaPlugin(this.makePluginContext('tuya'));
    const tapoPlugin = new TapoPlugin(this.makePluginContext('tapo'));
    const audioMixerPlugin = new AudioMixerPlugin(this.makePluginContext('audio-mixer'));
    const windowManagerPlugin = new WindowManagerPlugin(this.makePluginContext('window-manager'));
    const meetingsPlugin = new MeetingsPlugin(this.makePluginContext('meetings'));
    const slackPlugin = new SlackPlugin(this.makePluginContext('slack'));
    const calendarPlugin = new CalendarPlugin(this.makePluginContext('calendar'));
    const timerPlugin = new TimerPlugin(this.makePluginContext('timer'));
    const clipboardPlugin = new ClipboardPlugin(this.makePluginContext('clipboard'));
    timerPlugin.setActionExecutor((a, c) => this.executeAction(a as ActionDescriptor, c as ActionContext));
    const flowPlugin = new FlowControlPlugin(this.makePluginContext('flow'));
    const multiactionPlugin = new MultiactionPlugin(this.makePluginContext('multiaction'));
    const profileAutoPlugin = new ProfileAutoPlugin(this.makePluginContext('profile-auto'));
    const weatherPlugin = new WeatherPlugin(this.makePluginContext('weather'));
    const emailPlugin = new EmailPlugin(this.makePluginContext('email'));
    const notifyPlugin = new NotifyPlugin(this.makePluginContext('notify'));
    const systemPowerPlugin = new SystemPowerPlugin(this.makePluginContext('system-power'));
    const displayPlugin = new DisplayPlugin(this.makePluginContext('display'));
    const netPlugin = new NetPlugin(this.makePluginContext('net'));
    const pushToTalkPlugin = new PushToTalkPlugin(this.makePluginContext('push-to-talk'));
    const voicePlugin = new VoicePlugin(this.makePluginContext('voice'));
    const presenterPlugin = new PresenterPlugin(this.makePluginContext('presenter'));
    const officeCapturePlugin = new OfficeCapturePlugin(this.makePluginContext('office-capture'));
    const streamingExtraPlugin = new StreamingExtraPlugin(this.makePluginContext('streaming-extra'));
    const keylightPlugin = new KeylightPlugin(this.makePluginContext('keylight'));
    const mqttGenericPlugin = new MqttGenericPlugin(this.makePluginContext('mqtt-generic'));
    const dockerDevPlugin = new DockerDevPlugin(this.makePluginContext('docker-dev'));
    const launchersExtraPlugin = new LaunchersExtraPlugin(this.makePluginContext('launchers-extra'));
    const aiQuickPlugin = new AiQuickPlugin(this.makePluginContext('ai-quick'));
    const diceShoutoutPlugin = new DiceShoutoutPlugin(this.makePluginContext('dice-shoutout'));
    const simhubTelemetryPlugin = new SimhubTelemetryPlugin(this.makePluginContext('simhub-telemetry'));
    const vtuberStudioPlugin = new VtuberStudioPlugin(this.makePluginContext('vtuber-studio'));
    const vlcProPlugin = new VlcProPlugin(this.makePluginContext('vlc-pro'));
    const telegramBotPlugin = new TelegramBotPlugin(this.makePluginContext('telegram-bot'));

    // Set action executor for utility plugin
    utilityPlugin.setActionExecutor(this.executeAction.bind(this));
    // Set action executor for multiaction plugin (uses the existing ActionRunner)
    multiactionPlugin.setActionExecutor(this.executeAction.bind(this));
    // Universal mute: the system microphone is delegated to audio-mixer
    pushToTalkPlugin.setActionExecutor(this.executeAction.bind(this));
    // Flow-engine variables for the flow.set-var/toggle-var/get-var primitives
    flowPlugin.setVarHooks({
      getVar: (name) => this.getFlowVar(name) ?? undefined,
      setVar: (name, value) => this.setFlowVar(name, value),
      listVars: () => this.listFlowVars(),
    });
    // Executor for the structural branches flow.if-else/loop/try-catch
    // (they run sub-actions {type, parameters} with the existing runner).
    flowPlugin.setActionExecutor((a, c) => this.executeAction(a as ActionDescriptor, c as ActionContext));

    this.nativePlugins.push(
      multimediaPlugin,
      shellPlugin,
      httpPlugin,
      utilityPlugin,
      hotkeyPlugin,
      typeTextPlugin,
      inputMacroPlugin,
      openAppPlugin,
      pagePlugin,
      browserPlugin,
      pcVitalsPlugin,
      obsPlugin,
      homeAssistantPlugin,
      spotifyPlugin,
      discordPlugin,
      twitchPlugin,
      youtubePlugin,
      soundboardPlugin,
      voicemodPlugin,
      voicemeeterPlugin,
      shadowplayPlugin,
      webcamPlugin,
      photoshopPlugin,
      premierePlugin,
      davinciPlugin,
      blenderPlugin,
      midiOscPlugin,
      steamPlugin,
      minecraftPlugin,
      hueExtraPlugin,
      wledPlugin,
      nanoleafPlugin,
      shellyPlugin,
      goveePlugin,
      tuyaPlugin,
      tapoPlugin,
      audioMixerPlugin,
      windowManagerPlugin,
      meetingsPlugin,
      slackPlugin,
      calendarPlugin,
      timerPlugin,
      clipboardPlugin,
      flowPlugin,
      multiactionPlugin,
      profileAutoPlugin,
      weatherPlugin,
      emailPlugin,
      notifyPlugin,
      systemPowerPlugin,
      displayPlugin,
      netPlugin,
      pushToTalkPlugin,
      voicePlugin,
      presenterPlugin,
      officeCapturePlugin,
      streamingExtraPlugin,
      keylightPlugin,
      mqttGenericPlugin,
      dockerDevPlugin,
      launchersExtraPlugin,
      aiQuickPlugin,
      diceShoutoutPlugin,
      simhubTelemetryPlugin,
      vtuberStudioPlugin,
      vlcProPlugin,
      telegramBotPlugin
    );

    // Register all action handlers from native plugins
    for (const plugin of this.nativePlugins) {
      const manifest = plugin.getManifest();
      const handlers = plugin.getActionHandlers();

      for (const [actionType, handler] of handlers.entries()) {
        this.registerAction(`${manifest.id}.${actionType}`, handler);
      }

      console.log(`✓ Loaded native plugin: ${manifest.name} v${manifest.version}`);
    }
  }

  private setupBuiltInActions() {
    // Local actions («Lógica» group): compatibility with the web engine
    // (useKeyEngine) and the remote allowlist. They operate on the global scope
    // of the daemon's variable service.
    this.registerAction('local.set-var', async (params: any) => {
      const name = String(params?.name ?? '').trim();
      if (!name) throw new Error('Elige una variable');
      this.varStore.require(name);
      const value = params?.value !== undefined
        ? params.value
        : this.varStore.evalExpr(String(params?.expr ?? ''));
      const def = await this.varStore.set(name, value, { source: 'action:local.set-var' });
      return { name: def.name, value: def.value };
    });
    this.registerAction('local.toggle-var', async (params: any) => {
      const name = String(params?.name ?? '').trim();
      if (!name) throw new Error('Elige una variable');
      const def = await this.varStore.toggle(name, { source: 'action:local.toggle-var' });
      return { name: def.name, value: def.value };
    });
    this.registerAction('local.toast', async (params: any) => {
      const text = this.varStore.render(String(params?.text ?? '')) || '(mensaje vacío)';
      this.db.addLog({ level: 'info', message: `Toast: ${text}`, meta: { params }, ts: Date.now() });
      return { message: text };
    });
  }

  /** Access to the variable store (tests / API / flows). */
  public getVariableStore(): VariableStore {
    return this.varStore;
  }

  public registerAction(actionType: string, handler: Function): void {
    this.actionHandlers.set(actionType, handler);
    console.log(`✓ Registered action handler: ${actionType}`);
  }

  public async executeAction(
    action: ActionDescriptor,
    context: ActionContext
  ): Promise<ActionResult> {
    const actionId = action.id || uuidv4();
    const startTime = Date.now();

    // E2E safe mode (see e2e-safe.ts): under the Playwright suite,
    // actions with effects outside the app (windows, keys, shell,
    // sound, network…) are logged no-ops. Single filtering point: here
    // /actions/execute, /buttons/press (flow engine),
    // MCP/remote pulses and the nested steps of utility.macro/multiaction converge.
    // It replies success with `skipped` so as not to break sequences or tests.
    if (isGatedActionType(action.type) && isSafeModeEnabled(this.db)) {
      const duration = Date.now() - startTime;
      try {
        this.db.addLog({
          level: 'info',
          message: `Action omitida (modo seguro e2e): ${action.type}`,
          meta: { action: { type: action.type }, context, safeMode: true },
          ts: Date.now(),
        });
      } catch { /* best-effort: the skip is already decided */ }
      return {
        success: true,
        result: { skipped: 'e2e-safe-mode', type: action.type },
        duration,
      };
    }

    try {
      // Check cooldown
      if (action.cooldown && this.isOnCooldown(actionId, action.cooldown)) {
        return {
          success: false,
          error: 'Action is on cooldown',
          duration: 0
        };
      }

      // Check if already running (prevent double execution)
      if (this.runningActions.has(actionId)) {
        return {
          success: false,
          error: 'Action is already running',
          duration: 0
        };
      }

      // Log action start (skipped in silent polling: dynamic buttons
      // run every 500 ms and each run wrote 2 rows to
      // SQLite + WS broadcasts → 348k rows / 120 MB of spam).
      if (!(context as any)?.quiet) {
        this.db.addLog({
          level: 'info',
          message: `Action started: ${action.type}`,
          meta: { action, context },
          ts: startTime
        });
      }

      // Create execution promise
      const executionPromise = this.doExecuteAction(action, context);
      this.runningActions.set(actionId, executionPromise);

      // Execute with timeout
      const result = await this.executeWithTimeout(
        executionPromise,
        action.timeout || 30000 // 30s default timeout
      );

      const duration = Date.now() - startTime;

      // Update last execution time
      this.lastExecution.set(actionId, startTime);

      // Variables exposed by the action (variables/exposed.ts contract):
      // each successful run updates its declared state (e.g.
      // discord.toggle-mute → discordMuted). Best-effort: it never breaks.
      if (result.success !== false) {
        try {
          const { applyExposedResult } = await import('./variables/exposed');
          await applyExposedResult(this.varStore, action.type, (result as any)?.result, action.parameters);
        } catch { /* best-effort */ }
      }

      // Messages for the open web UI: the OS toast already went out (or the row
      // landed in Logs); this echo also paints the in-app toast so that
      // a hardware key is also seen in the open panel.
      if (result.success !== false && (action.type === 'notify.show' || action.type === 'local.toast')) {
        try {
          const r = (result as any)?.result ?? {};
          const message = typeof r?.message === 'string' ? r.message : '';
          const title = typeof r?.title === 'string' ? r.title : '';
          if (message) this.emitFlowEvent('notification.show', { title, message, source: action.type, ts: Date.now() });
        } catch { /* best-effort */ }
      }

      // Log result (skipped in silent polling; errors always logged).
      if (!(context as any)?.quiet) {
        this.db.addLog({
          level: result.success ? 'info' : 'error',
          message: `Action ${result.success ? 'completed' : 'failed'}: ${action.type}`,
          meta: { action, context, result, duration },
          ts: Date.now()
        });
      } else if (!result.success) {
        this.db.addLog({
          level: 'error',
          message: `Action failed: ${action.type}`,
          meta: { action, context, result, duration },
          ts: Date.now()
        });
      }

      return {
        ...result,
        duration
      };

    } catch (error) {
      const duration = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      this.db.addLog({
        level: 'error',
        message: `Action error: ${action.type} - ${errorMessage}`,
        meta: { action, context, error: errorMessage },
        ts: Date.now()
      });

      return {
        success: false,
        error: errorMessage,
        duration
      };
    } finally {
      this.runningActions.delete(actionId);
    }
  }

  private async doExecuteAction(
    action: ActionDescriptor,
    context: ActionContext
  ): Promise<ActionResult> {
    let handler = this.actionHandlers.get(action.type);

    // Fallback for plugin.action format - try base action type
    if (!handler && action.type.includes('.')) {
      const baseType = action.type.split('.')[1];
      handler = this.actionHandlers.get(baseType);
    }

    if (!handler) {
      throw new Error(`Unknown action type: ${action.type}`);
    }

    const result = await handler(this.interpolateParams(action.parameters || {}), context);

    return {
      success: true,
      result,
      duration: 0 // Will be set by caller
    };
  }

  /**
   * Substitutes {{vars.x}} in string parameters with known variables;
   * leaves unknown ones intact (HA Jinja, literals, …). Best-effort:
   * on any failure it returns the original parameters.
   */
  private interpolateParams(parameters: any): any {
    if (!parameters || typeof parameters !== 'object') return parameters;
    try {
      const out: any = Array.isArray(parameters) ? [...parameters] : { ...parameters };
      for (const k of Object.keys(out)) {
        if (k === 'pageId' || k === 'page_id') continue;
        if (typeof out[k] === 'string' && out[k].includes('{{')) {
          try { out[k] = this.varStore.renderLenient(out[k]); } catch { /* original */ }
        }
      }
      return out;
    } catch {
      return parameters;
    }
  }

  private async executeWithTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    // The timer is cleared on resolve: before, it survived 30 s for EVERY
    // run (including silent polling every 500 ms) and accumulated
    // tens of thousands of handles in long-lived daemons.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Action timeout')), timeoutMs);
      });
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private isOnCooldown(actionId: string, cooldownMs: number): boolean {
    const lastExecution = this.lastExecution.get(actionId);
    if (!lastExecution) return false;

    return (Date.now() - lastExecution) < cooldownMs;
  }

  // Built-in action implementations

  // Public methods for management

  public getRunningActions(): string[] {
    return Array.from(this.runningActions.keys());
  }

  public getNativePlugins(): NativePlugin[] {
    return this.nativePlugins;
  }

  public async cancelAction(actionId: string): Promise<boolean> {
    const runningAction = this.runningActions.get(actionId);
    if (!runningAction) {
      return false;
    }

    // TODO: Implement action cancellation
    this.runningActions.delete(actionId);

    this.db.addLog({
      level: 'info',
      message: `Action cancelled: ${actionId}`,
      meta: { actionId },
      ts: Date.now()
    });

    return true;
  }

  public getActionStats(): any {
    return {
      running: this.runningActions.size,
      registered: this.actionHandlers.size,
      lastExecutions: Object.fromEntries(this.lastExecution)
    };
  }

  // ================= Flow engine =================

  /** Engine startup: interrupted runs, seed variables, timers and key rules. */
  public async initFlows(): Promise<void> {
    if (this.flowsReady) return;
    this.flowsReady = true;
    try {
      const interrupted = this.flowStore.markInterruptedRuns();
      if (interrupted > 0) {
        this.db.addLog({ level: 'info', message: `Flows interrumpidos por reinicio: ${interrupted}`, meta: {}, ts: Date.now() });
      }
    } catch { /* best-effort */ }
    // Seed compatible with the client (useVars.defaultVars) if there is nothing.
    try {
      if (this.flowStore.listVars().length === 0) {
        this.flowStore.setVar({ name: 'contador', type: 'num', value: 0 });
        this.flowStore.setVar({ name: 'micSilenciado', type: 'bool', value: false });
        this.flowStore.setVar({ name: 'modoDirecto', type: 'txt', value: 'charla' });
      }
    } catch { /* best-effort */ }
    try {
      this.automationManager.startGlobal(this.safeListAutomations());
    } catch { /* best-effort */ }
    try {
      this.resyncButtonAutomations();
    } catch { /* best-effort */ }
    // Restore persisted `alt` rotation (mode 'alt' per key).
    try {
      const all = this.db.getAllSettings();
      for (const [k, v] of Object.entries(all ?? {})) {
        if (k.startsWith('flow.alt.')) {
          const n = parseInt(v, 10);
          if (Number.isFinite(n)) this.altIndex.set(k.slice('flow.alt.'.length), n);
        }
      }
    } catch { /* best-effort */ }
  }

  private safeListAutomations(): Automation[] {
    try {
      return this.flowStore.listAutomations().filter((a) => a && a.enabled !== false);
    } catch { return []; }
  }

  /** Runs nodes with persistent run record + timeout/cancellation. */
  public async runFlowNodes(
    kind: string,
    label: string,
    nodes: FlowNode[],
    ctx: FlowContext,
    opts: { timeout?: number; canExecute?: (type: string) => boolean } = {},
  ): Promise<{ success: boolean; runId: string; cancelled: boolean; results: any[]; error?: string; duration: number }> {
    const runId = uuidv4();
    const started = Date.now();
    try {
      this.flowStore.createRun({ id: runId, kind, label, status: 'running', started_at: started });
    } catch { /* best-effort */ }
    const fullCtx: FlowContext = { ...ctx, timestamp: ctx.timestamp ?? Date.now() };
    let res: { success: boolean; runId: string; cancelled: boolean; results: any[]; error?: string; duration: number };
    try {
      res = await this.flowEngine.execute(nodes, fullCtx, { runId, runLabel: label, timeout: opts.timeout, canExecute: opts.canExecute });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      res = { success: false, runId, cancelled: false, results: [], error: message, duration: Date.now() - started };
    }
    try {
      this.flowStore.finishRun(runId, {
        status: res.cancelled ? 'cancelled' : res.success ? 'finished' : 'error',
        finished_at: Date.now(),
        error: (res as any).error,
      });
    } catch { /* best-effort */ }
    return res;
  }

  /** Runs a saved script (with inputs) or ad-hoc nodes. */
  public async executeFlow(
    input: { scriptId: string; inputs?: Record<string, any>; outputVar?: string } | { nodes: FlowNode[] },
    ctx: FlowContext,
    opts: { timeout?: number; canExecute?: (type: string) => boolean } = {},
  ): Promise<{ success: boolean; runId: string; cancelled: boolean; results: any[]; error?: string; duration: number }> {
    let nodes: FlowNode[];
    let label = 'flow';
    if ('scriptId' in input) {
      nodes = [{ kind: 'script', scriptId: input.scriptId, inputs: input.inputs ?? {}, outputVar: input.outputVar }];
      label = `script:${input.scriptId}`;
    } else {
      nodes = input.nodes;
    }
    return this.runFlowNodes('flow', label, nodes, ctx, opts);
  }

  /**
   * Runs a dashboard/HW key as a flow: base actions per `mode`
   * (seq/par/alt) + `when` rules for the pressType. This is the canonical path both
   * for the web and for `hw-driver/streamdeck-driver.ts`, with or without UI.
   */
  public async executeButtonFlow(
    button: { id?: string; page_id?: string; pageId?: string; position?: number; data?: any } | any,
    ctx: ActionContext,
    opts: { canExecute?: (type: string) => boolean } = {},
  ): Promise<{ success: boolean; runId: string; cancelled: boolean; results: any[]; error?: string; duration: number; empty?: boolean; busy?: boolean; disabled?: boolean }> {
    const data = button?.data ?? button ?? {};
    const pressType = this.normalizePressType((ctx as any)?.pressType) ?? 'short';
    const buttonId = button?.id ?? (ctx as any)?.buttonId;
    const pageId = button?.page_id ?? button?.pageId ?? (ctx as any)?.pageId;
    const position = button?.position ?? (ctx as any)?.position;
    // Maintenance: the key is disabled without being deleted (dry-run).
    // Runs nothing and writes no press logs; the caller distinguishes by
    // `disabled: true` (the UI dims the key instead of hiding it).
    if (data && (data as any).disabled === true) {
      return { success: true, runId: uuidv4(), cancelled: false, results: [], duration: 0, disabled: true, empty: true };
    }
    const fullCtx: FlowContext = {
      ...(ctx as any),
      buttonId, pageId, position,
      pressType, trigger: pressType,
      source: (ctx as any)?.source ?? 'button',
      timestamp: (ctx as any)?.timestamp ?? Date.now(),
    };
    const { nodes, hasContent, mode } = buttonDataToNodes(data, pressType);
    let finalNodes = nodes;
    if (mode === 'alt' && pressType === 'short') {
      // `pressActions.click` wins if it has content (mirror of `actions[]`).
      // Disabled rows (`enabled: false`) do not rotate: they are filtered out beforehand.
      const rawClick = (data as any)?.pressActions?.click
      const all = Array.isArray(rawClick) && rawClick.length
        ? rawClick
        : (Array.isArray(data?.actions) ? data.actions : []);
      const actions = all.filter((a: any) => (a as any)?.enabled !== false)
      if (!actions.length) {
        return { success: true, runId: uuidv4(), cancelled: false, results: [], duration: 0, empty: true };
      }
      const key = `${pageId ?? ''}:${position ?? ''}`;
      const i = this.altIndex.get(key) ?? 0;
      finalNodes = [legacyActionToNode(actions[i % actions.length])];
      this.altIndex.set(key, i + 1);
      try {
        this.db.setSetting(`flow.alt.${key}`, String(i + 1));
      } catch { /* best-effort */ }
    }
    if (!hasContent || finalNodes.length === 0) {
      return { success: true, runId: uuidv4(), cancelled: false, results: [], duration: 0, empty: true };
    }
    // Lock per (key + pressType): if the same press is still in flight,
    // the re-press is ignored (best-effort, writing no logs so as not to
    // amplify the burst). The key includes the pressType so as not to break
    // multi-tap: an in-flight `short` does not block a later `double` (the
    // HW PressTracker and the web engine emit them as distinct gestures).
    const lockKey = this.buttonLockKey(buttonId, pageId, position, pressType);
    if (lockKey && this.buttonLocks.has(lockKey)) {
      return { success: false, runId: uuidv4(), cancelled: false, results: [], error: 'Button is busy', duration: 0, busy: true };
    }
    if (lockKey) this.buttonLocks.add(lockKey);
    try {
      const res = await this.runFlowNodes('button', `button:${buttonId ?? '?'}:${pressType}`, finalNodes, fullCtx, opts);
      this.writePressLogs(button, fullCtx, finalNodes, res);
      return res;
    } finally {
      if (lockKey) this.buttonLocks.delete(lockKey);
    }
  }

  /**
   * Runs the flow of ONE dial/encoder gesture (item 232): discrete
   * `cw`/`ccw` rotation per report (with `ticks` in the context),
   * `push` press resolved by pressType, or touch-strip gesture
   * `touch`/`longTouch`/`swipe` (item 233; with `position` and, for swipe,
   * `from`/`to` in the context). Generalizes the `executeButtonFlow`
   * path without touching it: same nodes via
   * `encoderDataToNodes`, same `runFlowNodes`, continuous context
   * (`encoderIndex`, `ticks`, `pressed`) exposed to expressions.
   * No button press-logs (the table is per key) nor press locking:
   * the tick burst is the driver's decision (1 run
   * per report, no coalescing in this phase).
   */
  public async executeEncoderFlow(
    encoder: { id?: string; page_id?: string; pageId?: string; encoder_index?: number; encoderIndex?: number; data?: any } | any,
    ctx: any,
    opts: { canExecute?: (type: string) => boolean } = {},
  ): Promise<{ success: boolean; runId: string; cancelled: boolean; results: any[]; error?: string; duration: number; empty?: boolean }> {
    const data = encoder?.data ?? {};
    const encoderId = encoder?.id ?? (ctx as any)?.encoderId;
    const pageId = encoder?.page_id ?? encoder?.pageId ?? (ctx as any)?.pageId;
    const encoderIndex = encoder?.encoder_index ?? encoder?.encoderIndex ?? (ctx as any)?.encoderIndex;
    const triggerRaw = String((ctx as any)?.trigger ?? '');
    const isPush = triggerRaw === 'push';
    const pressType = isPush ? (this.normalizePressType((ctx as any)?.pressType) ?? 'short') : undefined;
    // Touch strip (item 233): flat lists like cw/ccw; the context already
    // brings position/from/to via spread of `ctx` (see fullCtx).
    const stripTrigger =
      triggerRaw === 'touch' || triggerRaw === 'longTouch' || triggerRaw === 'swipe' ? triggerRaw : null;
    const triggerKey: any = isPush
      ? { push: pressType }
      : (stripTrigger ?? (triggerRaw === 'ccw' ? 'ccw' : 'cw'));
    const { nodes, hasContent } = encoderDataToNodes(data, triggerKey);
    if (!hasContent || nodes.length === 0) {
      return { success: true, runId: uuidv4(), cancelled: false, results: [], duration: 0, empty: true };
    }
    const fullCtx: FlowContext = {
      ...(ctx as any),
      encoderId, pageId, encoderIndex,
      trigger: triggerRaw || (isPush ? 'push' : 'cw'),
      ...(isPush ? { pressType } : {}),
      source: (ctx as any)?.source ?? 'encoder',
      timestamp: (ctx as any)?.timestamp ?? Date.now(),
    };
    const label = `encoder:${encoderId ?? '?'}:${isPush ? `push:${pressType}` : triggerRaw}`;
    return this.runFlowNodes('encoder', label, nodes, fullCtx, opts);
  }

  /** Keys of the in-flight press lock (button-lock). */
  private buttonLocks = new Set<string>();

  /**
   * Lock key: `btn:<buttonId|page:position>:<pressType>`.
   * With no identity (neither button nor page+position) it cannot be locked:
   * returns null and the run proceeds unguarded.
   */
  private buttonLockKey(buttonId: unknown, pageId: unknown, position: unknown, pressType: string): string | null {
    const who = typeof buttonId === 'string' && buttonId
      ? `id:${buttonId}`
      : typeof pageId === 'string' && pageId && Number.isInteger(position)
        ? `pos:${pageId}:${position}`
        : null;
    if (!who) return null;
    return `btn:${who}:${pressType}`;
  }

  /** Should press logs be recorded? (`logs.press_enabled`, default yes). */
  private pressLogsEnabled(): boolean {
    try {
      return this.db.getSetting('logs.press_enabled') !== 'false';
    } catch { return true; }
  }

  /** deviceId from the context + deviceName from `devices`/`device_sessions`. */
  private resolvePressDevice(ctx: any): { deviceId: string | null; deviceName: string | null } {
    const raw = ctx?.deviceId ?? ctx?.device_id ?? ctx?.clientId ?? null;
    const deviceId = raw === null || raw === undefined ? null : String(raw);
    let deviceName: string | null = null;
    if (deviceId) {
      try {
        deviceName = this.db.getDevice(deviceId)?.name
          ?? this.db.getDeviceSession(deviceId)?.name ?? null;
      } catch { /* best-effort */ }
    }
    return { deviceId, deviceName };
  }

  /**
   * Writes one row per (press × leaf action) with the same runId.
   * Total best-effort (try/catch): it never breaks the run. It does not write if
   * the button is empty, if the context is `quiet` (silent polling) or if
   * `logs.press_enabled` is 'false'. NEVER persists `parameters` (secrets).
   */
  private writePressLogs(
    button: any, ctx: FlowContext, nodes: FlowNode[],
    res: { runId: string; duration: number; results: Array<{ kind: string; type?: string; success: boolean; error?: string; result?: any }> },
  ): void {
    try {
      if (!nodes.length || !res?.results?.length) return;
      if ((ctx as any)?.quiet) return;
      if (!this.pressLogsEnabled()) return;
      const leaves = flattenPressActionLeaves(nodes, res.results);
      if (!leaves.length) return;
      const { deviceId, deviceName } = this.resolvePressDevice(ctx);
      let profileId: string | null = (ctx as any)?.profileId ?? null;
      const pageId: string | null = (ctx as any)?.pageId ?? button?.page_id ?? button?.pageId ?? null;
      if (!profileId && pageId) {
        try { profileId = this.db.getPage(pageId)?.profile_id ?? null; }
        catch { /* no page: null */ }
      }
      const ts = Date.now();
      const pressType = DatabaseService.normalizePressType((ctx as any)?.pressType);
      const source = (ctx as any)?.source ?? 'button';
      const buttonId = String(button?.id ?? (ctx as any)?.buttonId ?? '');
      if (!buttonId) return;
      const position = button?.position ?? (ctx as any)?.position ?? null;
      const rows = leaves.map((leaf, i) => ({
        ts, buttonId, pageId, profileId, position,
        pressType, deviceId, deviceName, source,
        actionType: leaf.actionType, actionIndex: i,
        actionId: leaf.actionId, runId: res.runId,
        success: leaf.success,
        error: typeof leaf.error === 'string' ? leaf.error.slice(0, 500) : null,
        durationMs: res.duration ?? null,
        meta: { pressType, source },
      }));
      const tx = (this.db as any)?.transaction?.bind(this.db);
      if (typeof tx === 'function') {
        tx(() => { for (const row of rows) this.db.addPressLog(row); });
      } else {
        for (const row of rows) this.db.addPressLog(row);
      }
      // Per-press summary in `logs` (one row): the HW path and the web leave
      // the same trace in the Logs menu, with error level if something failed.
      try {
        const ok = leaves.filter((l) => l.success).length;
        const failed = leaves.length - ok;
        const firstErr = leaves.find((l) => !l.success)?.error;
        this.db.addLog({
          level: failed > 0 ? 'error' : 'info',
          message: failed > 0
            ? `Botón ${buttonId} (${source}/${pressType}): ${failed}/${leaves.length} acciones fallaron${firstErr ? `: ${firstErr}` : ''}`
            : `Botón ${buttonId} (${source}/${pressType}): pulsación ejecutada (${ok}/${leaves.length} acciones ok)`,
          meta: { buttonId, pageId, pressType, source, runId: res.runId, ok, failed },
          ts: Date.now(),
        });
      } catch { /* best-effort */ }
      // Opportunistic pruning (configurable retention, best-effort).
      try {
        const keepMax = Number(this.db.getSetting('logs.press_keep_max') ?? '10000');
        const keepDays = Number(this.db.getSetting('logs.press_keep_days') ?? '30');
        if (Number.isFinite(keepMax) || Number.isFinite(keepDays)) {
          this.db.prunePressLogs(keepMax, keepDays);
        }
      } catch { /* best-effort */ }
    } catch { /* best-effort: the press already ran */ }
  }

  private normalizePressType(v: unknown): PressType | null {
    return v === 'short' || v === 'long' || v === 'double' || v === 'triple' || v === 'touch-start' || v === 'touch-end'
      ? v : v === 'press' || v === 'click' ? 'short' : null;
  }

  /** Cancels an in-progress flow run. */
  public cancelFlow(runId: string): boolean {
    const ok = this.flowEngine.cancel(runId);
    if (ok) {
      try {
        this.flowStore.finishRun(runId, { status: 'cancelled', finished_at: Date.now() });
        this.db.addLog({ level: 'info', message: `Flow cancelado: ${runId}`, meta: { runId }, ts: Date.now() });
        this.emitFlowEvent('flow.finished', { runId, cancelled: true, timestamp: Date.now() });
      } catch { /* best-effort */ }
    }
    return ok;
  }

  public getFlowRunning(): string[] {
    return this.flowEngine.getRunning();
  }

  public getFlowStats(): any {
    let scripts = 0, automations = 0, vars = 0;
    try {
      scripts = this.flowStore.listScripts().length;
      automations = this.flowStore.listAutomations().length;
      vars = this.flowStore.listVars().length;
    } catch { /* memory */ }
    return {
      running: this.flowEngine.getRunning().length,
      scripts,
      automations,
      vars,
      persistent: this.flowStore.persistent,
    };
  }

  // ---- Global variables ----

  public listFlowVars(): FlowVar[] {
    try { return this.flowStore.listVars(); } catch { return []; }
  }

  public getFlowVar(name: string): FlowVar | null {
    try { return this.flowStore.getVar(name); } catch { return null; }
  }

  /** Sets a global variable (creates num/bool/txt from the value if new). */
  public setFlowVar(name: string, value: any): boolean {
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('Nombre de variable vacío');
    const existing = this.getFlowVar(clean);
    const type = existing?.type ?? (typeof value === 'number' ? 'num' : typeof value === 'boolean' ? 'bool' : 'txt');
    const coerced = type === 'num'
      ? (Number.isFinite(Number(value)) ? Number(value) : 0)
      : type === 'bool'
        ? (value === true || value === 'true' || value === '1' || (typeof value === 'number' && value !== 0))
        : String(value ?? '');
    const changed = !existing || existing.value !== coerced;
    try {
      this.flowStore.setVar({ name: clean, type, value: coerced });
    } catch (e) {
      throw e instanceof Error ? e : new Error('No se pudo guardar la variable');
    }
    if (changed) {
      this.db.addLog({ level: 'info', message: `Variable ${clean} = ${JSON.stringify(coerced)}`, meta: { var: clean }, ts: Date.now() });
      this.emitFlowEvent('var.changed', { name: clean, value: coerced, type, timestamp: Date.now() });
      try {
        this.automationManager.handleVariableChange(clean, this.safeListAutomations());
      } catch { /* best-effort */ }
    }
    return changed;
  }

  public deleteFlowVar(name: string): void {
    try { this.flowStore.deleteVar(name); } catch { /* best-effort */ }
    this.emitFlowEvent('var.changed', { name, deleted: true, timestamp: Date.now() });
  }

  // ---- Reusable scripts ----

  public listFlowScripts(): FlowScript[] {
    try { return this.flowStore.listScripts(); } catch { return []; }
  }

  public saveFlowScript(s: { id?: string; name: string; inputs?: string[]; timeout?: number; nodes: FlowNode[] }): FlowScript {
    if (!s || !Array.isArray(s.nodes)) throw new Error('Script sin nodos');
    const full: FlowScript = {
      id: s.id ?? uuidv4(),
      name: String(s.name ?? 'Sin nombre'),
      inputs: Array.isArray(s.inputs) ? s.inputs : [],
      timeout: typeof s.timeout === 'number' ? s.timeout : undefined,
      nodes: s.nodes,
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    const prev = this.flowStore.getScript(full.id);
    if (prev) full.created_at = (prev as any).created_at ?? full.created_at;
    this.flowStore.saveScript(full);
    this.db.addLog({ level: 'info', message: `Script guardado: ${full.name}`, meta: { scriptId: full.id }, ts: Date.now() });
    return full;
  }

  public deleteFlowScript(id: string): void {
    this.flowStore.deleteScript(id);
  }

  // ---- Global automations ----

  public listAutomations(): Automation[] {
    try { return this.flowStore.listAutomations(); } catch { return []; }
  }

  public saveAutomation(a: { id?: string; name: string; enabled?: boolean; trigger: any; scriptId?: string; nodes?: FlowNode[]; inputs?: any }): Automation {
    if (!a || !a.trigger || typeof a.trigger.kind !== 'string') throw new Error('Automatización sin trigger válido');
    const kind = a.trigger.kind;
    if (!['event', 'timer', 'var', 'load'].includes(kind)) throw new Error(`Trigger no soportado: ${kind}`);
    if (kind === 'timer') {
      const s = Math.max(1, Math.round(Number(a.trigger.everySec) || 0));
      if (!(s >= 1 && s <= 86400)) throw new Error('everySec debe estar entre 1 y 86400');
    }
    if (kind === 'var' && !a.trigger.varName) throw new Error('Trigger var sin varName');
    if (kind === 'event' && !a.trigger.event) throw new Error('Trigger event sin event');
    const full: Automation = {
      id: a.id ?? uuidv4(),
      name: String(a.name ?? 'Sin nombre'),
      enabled: a.enabled !== false,
      trigger: a.trigger,
      scriptId: a.scriptId,
      nodes: a.nodes,
      inputs: a.inputs,
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    const prev = this.flowStore.getAutomation(full.id);
    if (prev) full.created_at = (prev as any).created_at ?? full.created_at;
    this.flowStore.saveAutomation(full);
    this.automationManager.reload(this.safeListAutomations());
    this.db.addLog({ level: 'info', message: `Automatización guardada: ${full.name}`, meta: { automationId: full.id }, ts: Date.now() });
    return full;
  }

  public deleteAutomation(id: string): void {
    this.flowStore.deleteAutomation(id);
    this.automationManager.reload(this.safeListAutomations());
  }

  /** Fires `event` automations manually (API/UI). */
  public emitAutomationEvent(event: string, payload: any = {}): void {
    try {
      this.automationManager.handleEvent(event, payload, this.safeListAutomations());
    } catch { /* best-effort */ }
  }

  /** Runs the page's `load` rules (when it opens). */
  public handlePageLoad(pageId: string): void {
    try {
      this.automationManager.handlePageLoad(pageId, this.safeListAutomations());
    } catch { /* best-effort */ }
  }

  private resyncTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Deferred version of `resyncButtonAutomations` for the hot path
   * (button POST/PUT/DELETE/reorder): a burst of consecutive edits
   * (dragging an action, move/resize in free mode, swaps) collapses into ONE single
   * rescan instead of a synchronous one per write delaying the HTTP
   * response. The persisted state is already up to date; the resync only rebuilds
   * in-memory rule timers, so deferring it is safe.
   */
  public scheduleResyncButtonAutomations(delayMs: number = 250): void {
    if (this.resyncTimer) return; // one is already scheduled: coalesce
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null;
      try {
        this.resyncButtonAutomations();
      } catch { /* best-effort */ }
    }, Math.max(0, delayMs));
  }

  /** Re-reads all keys and syncs load/timer/var rules. */
  public resyncButtonAutomations(): void {
    const buttons: Array<{ id: string; page_id: string; position: number; data: any }> = [];
    try {
      for (const profile of this.db.getProfiles() ?? []) {
        for (const page of this.db.getPagesByProfile(profile.id) ?? []) {
          for (const b of this.db.getButtonsByPage(page.id) ?? []) {
            buttons.push({ id: b.id, page_id: (b as any).page_id ?? page.id, position: (b as any).position ?? 0, data: (b as any).data });
          }
        }
      }
    } catch { /* no DB: nothing to sync */ }
    this.automationManager.syncButtons(buttons);
  }

  public dispose(): void {
    console.log('🧹 Cleaning up ActionRunner...');

    if (this.resyncTimer) {
      clearTimeout(this.resyncTimer);
      this.resyncTimer = null;
    }

    try {
      this.automationManager.stopAll();
    } catch { /* best-effort */ }

    // Dispose all native plugins
    for (const plugin of this.nativePlugins) {
      plugin.dispose();
    }

    this.nativePlugins = [];
    this.actionHandlers.clear();
    this.runningActions.clear();
    this.lastExecution.clear();
  }
}