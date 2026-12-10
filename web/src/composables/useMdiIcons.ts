import { defineComponent, h, ref, type Component } from 'vue'
import {
  mdiHomeAssistant,
  mdiHome,
  mdiHomeAutomation,
  mdiLightbulb,
  mdiLightbulbOn,
  mdiLightbulbOff,
  mdiLightbulbVariant,
  mdiLightbulbSpot,
  mdiLightbulbGroup,
  mdiLamp,
  mdiLampOutline,
  mdiLamps,
  mdiLedStrip,
  mdiLedStripVariant,
  mdiLedStripVariantOff,
  mdiCeilingLight,
  mdiCeilingLightMultiple,
  mdiChandelier,
  mdiFloorLamp,
  mdiFloorLampDual,
  mdiDeskLamp,
  mdiDeskLampOn,
  mdiDeskLampOff,
  mdiWallSconce,
  mdiWallSconceFlat,
  mdiWallSconceRound,
  mdiTrackLight,
  mdiSpotlight,
  mdiSpotlightBeam,
  mdiStringLights,
  mdiStringLightsOff,
  mdiPower,
  mdiPowerPlug,
  mdiPowerSocketEu,
  mdiThermostat,
  mdiThermostatAuto,
  mdiHomeThermometer,
  mdiHomeSwitch,
  mdiHomeLock,
  mdiHomeLockOpen,
  mdiHomeLightbulb,
  mdiFan,
  mdiAirConditioner,
  mdiBlinds,
  mdiBlindsOpen,
  mdiCurtains,
  mdiCurtainsClosed,
  mdiRollerShade,
  mdiRollerShadeClosed,
  mdiDoorOpen,
  mdiDoorClosed,
  mdiLock,
  mdiLockOpen,
  mdiGarage,
  mdiGarageOpen,
  mdiGarageVariant,
  mdiDoorbell,
  mdiDoorbellVideo,
  mdiCctv,
  mdiMotionSensor,
  mdiSmokeDetector,
  mdiShield,
  mdiKey,
  mdiEye,
  mdiEyeOff,
  mdiBell,
  mdiBellOff,
  mdiTelevision,
  mdiMonitor,
  mdiLaptop,
  mdiKeyboard,
  mdiMouse,
  mdiSpeaker,
  mdiSoundbar,
  mdiHeadphones,
  mdiMicrophone,
  mdiMicrophoneOff,
  mdiWebcam,
  mdiCamera,
  mdiProjector,
  mdiRemoteTv,
  mdiGamepadVariant,
  mdiControllerClassic,
  mdiCast,
  mdiNas,
  mdiRouterWireless,
  mdiServer,
  mdiWifi,
  mdiBluetooth,
  mdiLan,
  mdiUsb,
  mdiHarddisk,
  mdiBattery,
  mdiBatteryCharging,
  mdiPrinter,
  mdiPlay,
  mdiPause,
  mdiStop,
  mdiSkipNext,
  mdiSkipPrevious,
  mdiVolumeHigh,
  mdiVolumeMedium,
  mdiVolumeLow,
  mdiVolumeMute,
  mdiMusic,
  mdiMovie,
  mdiImage,
  mdiRecord,
  mdiClock,
  mdiTimer,
  mdiAlarm,
  mdiCalendar,
  mdiWeatherSunny,
  mdiWeatherNight,
  mdiCoffee,
  mdiRobotVacuum,
  mdiRobotVacuumVariant,
  mdiRobotVacuumOff,
  mdiWashingMachine,
  mdiTumbleDryer,
  mdiDishwasher,
  mdiFridge,
  mdiMicrowave,
  mdiStove,
  mdiSprinkler,
  mdiPool,
  mdiCar,
  mdiBike,
  mdiBed,
  mdiShower,
  mdiBathtub,
  mdiCog,
  mdiWrench,
  mdiMagnify,
  mdiPlus,
  mdiMinus,
  mdiCheck,
  mdiClose,
  mdiRefresh,
  mdiSync,
  mdiUndo,
  mdiRedo,
  mdiContentSave,
  mdiDownload,
  mdiUpload,
  mdiTrashCan,
  mdiFolder,
  mdiFile,
  mdiStar,
  mdiHeart,
  mdiTrophy,
  mdiPuzzle,
  mdiDice5,
  mdiRocket,
  mdiRobot,
  mdiEmail,
  mdiMessage,
  mdiPhone,
  mdiVideo,
  mdiBriefcase,
  mdiOfficeBuilding,
  mdiCodeBraces,
  mdiConsole,
  mdiDatabase,
  mdiBug,
  mdiSolarPower,
  mdiBroadcast,
} from '@mdi/js'

/**
 * Iconos Material Design Icons (Pictogrammers, Apache-2.0) para la pestaña
 * «Material» del selector de iconos. El valor guardado es `mdi:<kebab>`
 * (p. ej. `mdi:home-assistant`), que resuelven tanto la web (este módulo +
 * useDynamicIcon) como el Stream Deck físico
 * (daemon/src/hw-driver/streamdeck-driver.ts).
 *
 * Subset curado para StreamDeck (~170 de los ~7500 de MDI): domótica,
 * multimedia, red y acciones genéricas. Se importan estáticos (paths) para
 * render instantáneo con títulos en español; el RESTO del catálogo MDI se
 * carga bajo demanda con `ensureFullMdiCatalog()` (chunk diferido, no entra
 * en el arranque) y vale igual en la web y en el Stream Deck físico
 * (el daemon resuelve cualquier `mdi:<kebab>` contra `@mdi/js`).
 *
 * MDI no trae marcas (las retiró hace años), así que no pisa a la pestaña
 * «Marcas» (Simple Icons): es el complemento de Lucide para glifos
 * rellenos de domótica/técnicos.
 */

export interface MdiIconMark {
  /** Valor guardado en `button.data.icon` (`mdi:<kebab>`). */
  name: string
  /** Nombre legible para buscar en el diálogo. */
  title: string
  /** Ruta SVG (glifo relleno 24×24). */
  path: string
}

const MARKS: MdiIconMark[] = [
  { name: 'mdi:home-assistant', title: 'Home Assistant', path: mdiHomeAssistant },
  { name: 'mdi:home', title: 'Hogar', path: mdiHome },
  { name: 'mdi:home-automation', title: 'Automatización del hogar', path: mdiHomeAutomation },
  { name: 'mdi:lightbulb', title: 'Bombilla', path: mdiLightbulb },
  { name: 'mdi:lightbulb-on', title: 'Luz encendida', path: mdiLightbulbOn },
  { name: 'mdi:lightbulb-off', title: 'Bombilla apagada', path: mdiLightbulbOff },
  { name: 'mdi:lightbulb-variant', title: 'Bombilla variante', path: mdiLightbulbVariant },
  { name: 'mdi:lightbulb-spot', title: 'Bombilla foco', path: mdiLightbulbSpot },
  { name: 'mdi:lightbulb-group', title: 'Grupo de bombillas', path: mdiLightbulbGroup },
  { name: 'mdi:home-lightbulb', title: 'Luz del hogar', path: mdiHomeLightbulb },
  { name: 'mdi:lamp', title: 'Lámpara', path: mdiLamp },
  { name: 'mdi:lamp-outline', title: 'Lámpara (contorno)', path: mdiLampOutline },
  { name: 'mdi:lamps', title: 'Lámparas', path: mdiLamps },
  { name: 'mdi:led-strip', title: 'Tira LED', path: mdiLedStrip },
  { name: 'mdi:led-strip-variant', title: 'Tira LED variante', path: mdiLedStripVariant },
  { name: 'mdi:led-strip-variant-off', title: 'Tira LED apagada', path: mdiLedStripVariantOff },
  { name: 'mdi:ceiling-light', title: 'Plafón', path: mdiCeilingLight },
  { name: 'mdi:ceiling-light-multiple', title: 'Plafones', path: mdiCeilingLightMultiple },
  { name: 'mdi:chandelier', title: 'Lámpara de araña', path: mdiChandelier },
  { name: 'mdi:floor-lamp', title: 'Lámpara de pie', path: mdiFloorLamp },
  { name: 'mdi:floor-lamp-dual', title: 'Lámpara de pie doble', path: mdiFloorLampDual },
  { name: 'mdi:desk-lamp', title: 'Lámpara de escritorio', path: mdiDeskLamp },
  { name: 'mdi:desk-lamp-on', title: 'Lámpara de escritorio encendida', path: mdiDeskLampOn },
  { name: 'mdi:desk-lamp-off', title: 'Lámpara de escritorio apagada', path: mdiDeskLampOff },
  { name: 'mdi:wall-sconce', title: 'Aplique de pared', path: mdiWallSconce },
  { name: 'mdi:wall-sconce-flat', title: 'Aplique plano', path: mdiWallSconceFlat },
  { name: 'mdi:wall-sconce-round', title: 'Aplique redondo', path: mdiWallSconceRound },
  { name: 'mdi:track-light', title: 'Foco de riel', path: mdiTrackLight },
  { name: 'mdi:spotlight', title: 'Foco', path: mdiSpotlight },
  { name: 'mdi:spotlight-beam', title: 'Haz de foco', path: mdiSpotlightBeam },
  { name: 'mdi:string-lights', title: 'Guirnalda de luces', path: mdiStringLights },
  { name: 'mdi:string-lights-off', title: 'Guirnalda apagada', path: mdiStringLightsOff },
  { name: 'mdi:power', title: 'Encendido', path: mdiPower },
  { name: 'mdi:power-plug', title: 'Enchufe', path: mdiPowerPlug },
  { name: 'mdi:power-socket-eu', title: 'Enchufe EU', path: mdiPowerSocketEu },
  { name: 'mdi:thermostat', title: 'Termostato', path: mdiThermostat },
  { name: 'mdi:fan', title: 'Ventilador', path: mdiFan },
  { name: 'mdi:air-conditioner', title: 'Aire acondicionado', path: mdiAirConditioner },
  { name: 'mdi:blinds', title: 'Persiana', path: mdiBlinds },
  { name: 'mdi:curtains', title: 'Cortina', path: mdiCurtains },
  { name: 'mdi:roller-shade', title: 'Estor', path: mdiRollerShade },
  { name: 'mdi:door-open', title: 'Puerta abierta', path: mdiDoorOpen },
  { name: 'mdi:door-closed', title: 'Puerta cerrada', path: mdiDoorClosed },
  { name: 'mdi:lock', title: 'Bloqueado', path: mdiLock },
  { name: 'mdi:lock-open', title: 'Desbloqueado', path: mdiLockOpen },
  { name: 'mdi:garage', title: 'Garaje', path: mdiGarage },
  { name: 'mdi:doorbell', title: 'Timbre', path: mdiDoorbell },
  { name: 'mdi:cctv', title: 'Videovigilancia', path: mdiCctv },
  { name: 'mdi:motion-sensor', title: 'Sensor de movimiento', path: mdiMotionSensor },
  { name: 'mdi:smoke-detector', title: 'Detector de humo', path: mdiSmokeDetector },
  { name: 'mdi:shield', title: 'Seguridad', path: mdiShield },
  { name: 'mdi:key', title: 'Llave', path: mdiKey },
  { name: 'mdi:eye', title: 'Ver', path: mdiEye },
  { name: 'mdi:eye-off', title: 'Ocultar', path: mdiEyeOff },
  { name: 'mdi:bell', title: 'Aviso', path: mdiBell },
  { name: 'mdi:bell-off', title: 'Silencio', path: mdiBellOff },
  { name: 'mdi:television', title: 'Televisión', path: mdiTelevision },
  { name: 'mdi:monitor', title: 'Monitor', path: mdiMonitor },
  { name: 'mdi:laptop', title: 'Portátil', path: mdiLaptop },
  { name: 'mdi:keyboard', title: 'Teclado', path: mdiKeyboard },
  { name: 'mdi:mouse', title: 'Ratón', path: mdiMouse },
  { name: 'mdi:speaker', title: 'Altavoz', path: mdiSpeaker },
  { name: 'mdi:soundbar', title: 'Barra de sonido', path: mdiSoundbar },
  { name: 'mdi:headphones', title: 'Auriculares', path: mdiHeadphones },
  { name: 'mdi:microphone', title: 'Micrófono', path: mdiMicrophone },
  { name: 'mdi:microphone-off', title: 'Micrófono apagado', path: mdiMicrophoneOff },
  { name: 'mdi:webcam', title: 'Cámara web', path: mdiWebcam },
  { name: 'mdi:camera', title: 'Cámara', path: mdiCamera },
  { name: 'mdi:projector', title: 'Proyector', path: mdiProjector },
  { name: 'mdi:remote-tv', title: 'Mando de TV', path: mdiRemoteTv },
  { name: 'mdi:gamepad-variant', title: 'Mando de juego', path: mdiGamepadVariant },
  { name: 'mdi:controller-classic', title: 'Mando clásico', path: mdiControllerClassic },
  { name: 'mdi:cast', title: 'Emitir pantalla', path: mdiCast },
  { name: 'mdi:nas', title: 'NAS', path: mdiNas },
  { name: 'mdi:router-wireless', title: 'Router', path: mdiRouterWireless },
  { name: 'mdi:server', title: 'Servidor', path: mdiServer },
  { name: 'mdi:wifi', title: 'Wi-Fi', path: mdiWifi },
  { name: 'mdi:bluetooth', title: 'Bluetooth', path: mdiBluetooth },
  { name: 'mdi:lan', title: 'Red local', path: mdiLan },
  { name: 'mdi:usb', title: 'USB', path: mdiUsb },
  { name: 'mdi:harddisk', title: 'Disco duro', path: mdiHarddisk },
  { name: 'mdi:battery', title: 'Batería', path: mdiBattery },
  { name: 'mdi:battery-charging', title: 'Batería cargando', path: mdiBatteryCharging },
  { name: 'mdi:printer', title: 'Impresora', path: mdiPrinter },
  { name: 'mdi:play', title: 'Reproducir', path: mdiPlay },
  { name: 'mdi:pause', title: 'Pausa', path: mdiPause },
  { name: 'mdi:stop', title: 'Detener', path: mdiStop },
  { name: 'mdi:skip-next', title: 'Siguiente', path: mdiSkipNext },
  { name: 'mdi:skip-previous', title: 'Anterior', path: mdiSkipPrevious },
  { name: 'mdi:volume-high', title: 'Volumen alto', path: mdiVolumeHigh },
  { name: 'mdi:volume-medium', title: 'Volumen medio', path: mdiVolumeMedium },
  { name: 'mdi:volume-low', title: 'Volumen bajo', path: mdiVolumeLow },
  { name: 'mdi:volume-mute', title: 'Silenciar', path: mdiVolumeMute },
  { name: 'mdi:music', title: 'Música', path: mdiMusic },
  { name: 'mdi:movie', title: 'Película', path: mdiMovie },
  { name: 'mdi:image', title: 'Imagen', path: mdiImage },
  { name: 'mdi:record', title: 'Grabar', path: mdiRecord },
  { name: 'mdi:clock', title: 'Reloj', path: mdiClock },
  { name: 'mdi:timer', title: 'Temporizador', path: mdiTimer },
  { name: 'mdi:alarm', title: 'Alarma', path: mdiAlarm },
  { name: 'mdi:calendar', title: 'Calendario', path: mdiCalendar },
  { name: 'mdi:weather-sunny', title: 'Día soleado', path: mdiWeatherSunny },
  { name: 'mdi:weather-night', title: 'Noche', path: mdiWeatherNight },
  { name: 'mdi:coffee', title: 'Café', path: mdiCoffee },
  { name: 'mdi:robot-vacuum', title: 'Robot aspirador', path: mdiRobotVacuum },
  { name: 'mdi:washing-machine', title: 'Lavadora', path: mdiWashingMachine },
  { name: 'mdi:tumble-dryer', title: 'Secadora', path: mdiTumbleDryer },
  { name: 'mdi:dishwasher', title: 'Lavavajillas', path: mdiDishwasher },
  { name: 'mdi:fridge', title: 'Nevera', path: mdiFridge },
  { name: 'mdi:microwave', title: 'Microondas', path: mdiMicrowave },
  { name: 'mdi:stove', title: 'Cocina', path: mdiStove },
  { name: 'mdi:sprinkler', title: 'Riego', path: mdiSprinkler },
  { name: 'mdi:pool', title: 'Piscina', path: mdiPool },
  { name: 'mdi:car', title: 'Coche', path: mdiCar },
  { name: 'mdi:bike', title: 'Bicicleta', path: mdiBike },
  { name: 'mdi:bed', title: 'Cama', path: mdiBed },
  { name: 'mdi:shower', title: 'Ducha', path: mdiShower },
  { name: 'mdi:bathtub', title: 'Bañera', path: mdiBathtub },
  { name: 'mdi:cog', title: 'Ajustes', path: mdiCog },
  { name: 'mdi:wrench', title: 'Herramienta', path: mdiWrench },
  { name: 'mdi:magnify', title: 'Buscar', path: mdiMagnify },
  { name: 'mdi:plus', title: 'Añadir', path: mdiPlus },
  { name: 'mdi:minus', title: 'Quitar', path: mdiMinus },
  { name: 'mdi:check', title: 'Aceptar', path: mdiCheck },
  { name: 'mdi:close', title: 'Cerrar', path: mdiClose },
  { name: 'mdi:refresh', title: 'Recargar', path: mdiRefresh },
  { name: 'mdi:sync', title: 'Sincronizar', path: mdiSync },
  { name: 'mdi:undo', title: 'Deshacer', path: mdiUndo },
  { name: 'mdi:redo', title: 'Rehacer', path: mdiRedo },
  { name: 'mdi:content-save', title: 'Guardar', path: mdiContentSave },
  { name: 'mdi:download', title: 'Descargar', path: mdiDownload },
  { name: 'mdi:upload', title: 'Subir', path: mdiUpload },
  { name: 'mdi:trash-can', title: 'Papelera', path: mdiTrashCan },
  { name: 'mdi:folder', title: 'Carpeta', path: mdiFolder },
  { name: 'mdi:file', title: 'Archivo', path: mdiFile },
  { name: 'mdi:star', title: 'Favorito', path: mdiStar },
  { name: 'mdi:heart', title: 'Me gusta', path: mdiHeart },
  { name: 'mdi:trophy', title: 'Trofeo', path: mdiTrophy },
  { name: 'mdi:puzzle', title: 'Puzzle', path: mdiPuzzle },
  { name: 'mdi:dice-5', title: 'Dado', path: mdiDice5 },
  { name: 'mdi:rocket', title: 'Cohete', path: mdiRocket },
  { name: 'mdi:robot', title: 'Robot', path: mdiRobot },
  { name: 'mdi:email', title: 'Correo', path: mdiEmail },
  { name: 'mdi:message', title: 'Mensaje', path: mdiMessage },
  { name: 'mdi:phone', title: 'Teléfono', path: mdiPhone },
  { name: 'mdi:video', title: 'Vídeo', path: mdiVideo },
  { name: 'mdi:briefcase', title: 'Trabajo', path: mdiBriefcase },
  { name: 'mdi:office-building', title: 'Oficina', path: mdiOfficeBuilding },
  { name: 'mdi:code-braces', title: 'Código', path: mdiCodeBraces },
  { name: 'mdi:console', title: 'Terminal', path: mdiConsole },
  { name: 'mdi:database', title: 'Base de datos', path: mdiDatabase },
  { name: 'mdi:bug', title: 'Error', path: mdiBug },
  { name: 'mdi:solar-power', title: 'Energía solar', path: mdiSolarPower },
  { name: 'mdi:broadcast', title: 'Retransmitir', path: mdiBroadcast },
].sort((a, b) => a.title.localeCompare(b.title, 'es'))

/** Catálogo ordenado para la pestaña «Material» del diálogo. */
export const MDI_ICON_LIST: MdiIconMark[] = MARKS

const byName = new Map<string, MdiIconMark>(MARKS.map((m) => [m.name, m]))
const compCache = new Map<string, Component>()

/* ---------- Catálogo completo (~7500) bajo demanda ---------- */

/** Nombres→ruta del chunk diferido (curados + resto). */
const fullByName = new Map<string, string>()
/** Lista completa ordenada (null hasta que carga). */
const fullCatalog = ref<MdiIconMark[] | null>(null)
/** true cuando el chunk diferido ya está disponible. */
const fullReady = ref(false)
let fullPromise: Promise<MdiIconMark[]> | null = null

/** `mdiLedStrip` → `led-strip` (inverso del daemon). */
function kebabOfMdiExport(key: string): string | null {
  if (!/^mdi[A-Za-z0-9]/.test(key)) return null
  return key
    .slice(3)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
}

const prettifyKebab = (kebab: string): string =>
  kebab
    .split('-')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')

/**
 * Carga el catálogo MDI completo (chunk diferido de `@mdi/js`, fuera del
 * arranque). Los curados conservan su título en español; el resto usa el
 * nombre legible. Reintentable si la primera carga falla.
 */
export function ensureFullMdiCatalog(): Promise<MdiIconMark[]> {
  if (fullCatalog.value) return Promise.resolve(fullCatalog.value)
  if (!fullPromise) {
    fullPromise = import('@mdi/js')
      .then((mod: Record<string, unknown>) => {
        const curated = new Set(MARKS.map((m) => m.name))
        const extra: MdiIconMark[] = []
        for (const [key, value] of Object.entries(mod)) {
          if (key === 'default' || key === '__esModule') continue
          const kebab = kebabOfMdiExport(key)
          if (!kebab || typeof value !== 'string' || !/^[Mm]/.test(value)) continue
          const name = `mdi:${kebab}`
          if (curated.has(name)) continue
          fullByName.set(name, value)
          extra.push({ name, title: prettifyKebab(kebab), path: value })
        }
        for (const m of MARKS) fullByName.set(m.name, m.path)
        const all = [...MARKS, ...extra].sort((a, b) => a.title.localeCompare(b.title, 'es'))
        fullCatalog.value = all
        fullReady.value = true
        return all
      })
      .catch(() => {
        fullPromise = null
        return [...MARKS]
      })
  }
  return fullPromise
}

/** Precarga en segundo plano tras el arranque (cacheada por el navegador). */
if (typeof window !== 'undefined') {
  const idle = (window as any).requestIdleCallback as ((cb: () => void) => void) | undefined
  if (typeof idle === 'function') idle(() => void ensureFullMdiCatalog())
  else setTimeout(() => void ensureFullMdiCatalog(), 2000)
}

/** `true` si el nombre es un icono MDI del catálogo (curado o ya cargado). */
export function isMdiIconName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^mdi:[a-z0-9]+(-[a-z0-9]+)*$/.test(name) &&
    (byName.has(name) || fullByName.has(name))
  )
}

function svgIcon(path: string, size: number | string): ReturnType<typeof h> {
  return h(
    'svg',
    {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: '0 0 24 24',
      width: size,
      height: size,
      fill: 'currentColor',
      'aria-hidden': 'true',
    },
    [h('path', { d: path })],
  )
}

function cachedStatic(mark: MdiIconMark): Component {
  let c = compCache.get(mark.name)
  if (!c) {
    c = defineComponent({
      name: `MdiIcon${mark.title.replace(/[^A-Za-z0-9]/g, '')}`,
      props: { size: { type: [Number, String], default: 24 } },
      setup(props) {
        return () => svgIcon(mark.path, props.size)
      },
    })
    compCache.set(mark.name, c)
  }
  return c
}

/**
 * Componente que se autocorrige: si el glifo aún no está (chunk diferido en
 * camino), pinta un svg vacío y re-renderiza con el glifo al llegar.
 */
function pendingIcon(name: string): Component {
  const key = `pending:${name}`
  let c = compCache.get(key)
  if (!c) {
    c = defineComponent({
      name: 'MdiPending',
      props: { size: { type: [Number, String], default: 24 } },
      setup(props) {
        return () => {
          // Suscripción reactiva: al cargar el chunk se re-renderiza.
          const ready = fullReady.value
          void ready
          const path = fullByName.get(name)
          return svgIcon(path ?? '', props.size)
        }
      },
    })
    compCache.set(key, c)
  }
  return c
}

/**
 * Componente Vue del glifo (tintado con `currentColor`, como Lucide vía
 * `textColor`). Acepta `size` como los iconos Lucide; el resto de attrs
 * (`stroke-width`, `aria-hidden`…) caen al `<svg>` y no molestan.
 *
 * Resuelve el catálogo curado al instante y CUALQUIER otro icono MDI:
 * si el chunk diferido aún no llegó, devuelve un componente que pinta
 * el glifo en cuanto carga (y de paso dispara la carga).
 */
export function mdiIcon(name: unknown): Component | null {
  if (typeof name !== 'string' || !/^mdi:[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return null
  const mark = byName.get(name)
  if (mark) return cachedStatic(mark)
  const loaded = fullByName.get(name)
  if (loaded) {
    let c = compCache.get(name)
    if (!c) {
      c = defineComponent({
        name: `MdiIcon${name.replace(/[^A-Za-z0-9]/g, '')}`,
        props: { size: { type: [Number, String], default: 24 } },
        setup(props) {
          return () => svgIcon(loaded, props.size)
        },
      })
      compCache.set(name, c)
    }
    return c
  }
  void ensureFullMdiCatalog()
  return pendingIcon(name)
}

/** Lista completa para el diálogo (curada hasta que carga el chunk). */
export function useFullMdiCatalog() {
  return { fullCatalog, fullReady, ensureFullMdiCatalog }
}
