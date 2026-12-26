## [1.58.1](https://github.com/mikelgmh/BunDeck/compare/v1.58.0...v1.58.1) (2026-12-26)


### Bug Fixes

* **relay:** harden WS handlers against SQLITE_FULL, honest backoff and persistent cookie (item 225) ([#84](https://github.com/mikelgmh/BunDeck/issues/84)) ([04d2f8f](https://github.com/mikelgmh/BunDeck/commit/04d2f8fc5c85928dd9eebc75caf480cccf15d74e))

# [1.58.0](https://github.com/mikelgmh/BunDeck/compare/v1.57.0...v1.58.0) (2026-12-15)


### Bug Fixes

* **exposed:** publish real press-time state for net, wled, shelly, nanoleaf, push-to-talk ([ad363f8](https://github.com/mikelgmh/BunDeck/commit/ad363f8c2603fe5f3b717ffb0dad82d4c0c5bb77))
* live verification findings for real VPN support ([74e4887](https://github.com/mikelgmh/BunDeck/commit/74e488787b5a2b3faa136db2ff0f11bdad1f6cb2))
* **review:** address CodeRabbit findings on http.api-poll ([29dfa76](https://github.com/mikelgmh/BunDeck/commit/29dfa769be4033ae3c04463bf93d9472fb1e353f))
* **review:** address live-sync review findings ([6d1a3cf](https://github.com/mikelgmh/BunDeck/commit/6d1a3cf60b37eec5c74d4767a9c01fdf56b5b0bd))
* **security:** make OBS auth CodeQL suppression durable ([56ea672](https://github.com/mikelgmh/BunDeck/commit/56ea672c5ae4f28d94276f67042beb3dabf92a9e))
* **security:** suppress CodeQL false positive on protocol-mandated OBS auth hash ([e3a9a07](https://github.com/mikelgmh/BunDeck/commit/e3a9a076a5aa5ed109a8ec712f35070b201eb77d))
* **security:** use own-line CodeQL suppressions for protocol-mandated OBS auth hash ([5327f0f](https://github.com/mikelgmh/BunDeck/commit/5327f0f0de2a154194708ee762f9bc670b03904b))
* **test:** align focus-lock e2e pactl mock with asserted volume ([02b8b33](https://github.com/mikelgmh/BunDeck/commit/02b8b33c6a16456d543d686ee52bc63755a0ed2d))
* **test:** make VPN tests hermetic via platform seam in NetPlugin ([e49cd93](https://github.com/mikelgmh/BunDeck/commit/e49cd934a1c22731e47bd964996a255e6bc64985))
* **web:** English comment in VolumeRange live-sync block ([c4fe760](https://github.com/mikelgmh/BunDeck/commit/c4fe7607ee34838e35d48d218c88207381031a72))
* **web:** simplify api-poll JSON path builder, drop dead mappings hint ([9e41983](https://github.com/mikelgmh/BunDeck/commit/9e41983a4d840d9cc7df7c47a0463b3ef060488c))
* **web:** sync package-lock with swiper 14.5.0 ([3eec1ad](https://github.com/mikelgmh/BunDeck/commit/3eec1ad343a149fc1cee9213f86d847d7f0c1330))


### Features

* **audio:** per-window volume with focus-lock ([#78](https://github.com/mikelgmh/BunDeck/issues/78)) ([0204b65](https://github.com/mikelgmh/BunDeck/commit/0204b657308c41d26c6ddac6a5ab120d4cea7054))
* **daemon:** live external-state sync for audio (HA-watcher style) ([e3ab3d6](https://github.com/mikelgmh/BunDeck/commit/e3ab3d66a263e1de42b3083357e10f12918fd893))
* **discord:** live-sync voice buttons with Discord app mutes ([f663af6](https://github.com/mikelgmh/BunDeck/commit/f663af66faf770d1e1391c863c355eda9309f86d))
* **http:** generic HTTP API poll action with JSON-to-variable mapping ([98757cd](https://github.com/mikelgmh/BunDeck/commit/98757cd63dcd887397fca529d65ee9303a144855))
* **lan:** require host approval for QR/link invites ([282a189](https://github.com/mikelgmh/BunDeck/commit/282a1898fa5e999cfe9e68e8d91af9709971db7e))
* **net:** live external-state sync for wifi/bluetooth/vpn radio ([d2dc7f5](https://github.com/mikelgmh/BunDeck/commit/d2dc7f502c7c6889ba990950103b46b26deb9261))
* **obs:** event-subscription watcher for live stream/record/mute sync ([92ceb22](https://github.com/mikelgmh/BunDeck/commit/92ceb2201d5e8718c98deb8edd4adf78ee2f77a7))
* real VPN support with discovery and conditional status ([2104ef1](https://github.com/mikelgmh/BunDeck/commit/2104ef1961df0c191e1a50aab210eea0db256492))
* **smarthome:** LAN watchers so buttons follow physical-switch and vendor-app changes ([5b39204](https://github.com/mikelgmh/BunDeck/commit/5b3920481236fe216f33ede1c5901ca9b2daeaef))
* **watcher:** live-sync multimediaPlaying from OS transport state ([28893a2](https://github.com/mikelgmh/BunDeck/commit/28893a2b1acb77d262dc57b247e916bf86e417b3))
* **watcher:** live-sync screen brightness from OS Fn-key changes ([719c394](https://github.com/mikelgmh/BunDeck/commit/719c394a1c8ea29c951796390c9d078347e6b3a3)), closes [#5](https://github.com/mikelgmh/BunDeck/issues/5)
* **web:** live audio state in buttons and volume widget ([d22778d](https://github.com/mikelgmh/BunDeck/commit/d22778d10c94017d781709faa97fb9e33d78d834))
* **web:** per-action conditional defaults with auto-seed provenance ([88e09d9](https://github.com/mikelgmh/BunDeck/commit/88e09d959535c023f1b1d976355678bec65e9689))
* **web:** replace press-kinds overflow pager with Swiper ([a760668](https://github.com/mikelgmh/BunDeck/commit/a7606686974dba08b3c3b89513428e7b0c3ab3c5))

# [1.57.0](https://github.com/mikelgmh/BunDeck/compare/v1.56.0...v1.57.0) (2026-12-14)


### Bug Fixes

* **key-inspector:** conditional bg chip opens picker with no base color ([6b01e3d](https://github.com/mikelgmh/BunDeck/commit/6b01e3d6843efca2649c89c3d588561bd283f7bf))


### Features

* **web:** shared custom color picker with synced favorites ([cb0f21c](https://github.com/mikelgmh/BunDeck/commit/cb0f21cf1015eae4b02d8d86aa044729344f9041))

# [1.56.0](https://github.com/mikelgmh/BunDeck/compare/v1.55.0...v1.56.0) (2026-12-14)


### Bug Fixes

* **daemon:** hide console spawns on Windows (windowsHide) ([9f3593b](https://github.com/mikelgmh/BunDeck/commit/9f3593b4716f8e5baec47d7e767de28721fa14b7))
* **ghost-device:** forget cleans phantom locked screens, undo restores them ([5102b41](https://github.com/mikelgmh/BunDeck/commit/5102b41394985df216cf44464abf67ca25ee5b33))
* **lan:** reachable invite host and shared guest session token ([9161ec4](https://github.com/mikelgmh/BunDeck/commit/9161ec437a544b83c5a53970b97d1e15c091cae9)), closes [#25](https://github.com/mikelgmh/BunDeck/issues/25)
* **lan:** serve invite-link HTML without consuming the single-use code ([76c812f](https://github.com/mikelgmh/BunDeck/commit/76c812f843de1ce72f525512008f2e2d6e042c48))
* **launcher:** hide console spawns on Windows (CREATE_NO_WINDOW) ([6ce0aa3](https://github.com/mikelgmh/BunDeck/commit/6ce0aa32b6d91fdbdc88670dc92270a1d70789db))
* **rtc:** hermetic loopback ICE for P2P test, mocked DataChannel coverage ([1b20326](https://github.com/mikelgmh/BunDeck/commit/1b20326d092330501ee0264695126ccbbc130fd8))


### Features

* **daemon:** ghost-device tombstones with orphan reuse ([b914b0e](https://github.com/mikelgmh/BunDeck/commit/b914b0e602ba166b50ac419a2a28b82a9ca7cb4a))
* **web:** keypad presence badge and undo binding restore ([8a718cf](https://github.com/mikelgmh/BunDeck/commit/8a718cf8108a945bb064ade704f4449482c26aaf))

# [1.55.0](https://github.com/mikelgmh/BunDeck/compare/v1.54.0...v1.55.0) (2026-12-13)


### Features

* **git-deck:** add guided git flow plugin with branch widget ([314a1ad](https://github.com/mikelgmh/BunDeck/commit/314a1adce76eae3f6db1d0fdd6e25b4e80eac661))
* **input-macro:** record/replay keyboard+mouse macros with deck widget ([34f41da](https://github.com/mikelgmh/BunDeck/commit/34f41dacd28563a54eb662703b6cdf69a8014daa))
* **keys:** add Duplicate to key context menu ([0bcb1e0](https://github.com/mikelgmh/BunDeck/commit/0bcb1e07f1113809bf8ca727a0ec2625c54b2d1a))
* **nanoleaf-shelly:** add Nanoleaf panels + Shelly relay LAN plugin ([f33773f](https://github.com/mikelgmh/BunDeck/commit/f33773f089786985e291f1a605632ec5ff4ba603))
* **plugins:** add dice-shoutout and midi-feedback, verify office-capture ([d1f880d](https://github.com/mikelgmh/BunDeck/commit/d1f880d8453315d5536e79b06fb533c43e2c5344))
* **presskinds:** add overflow pager with prev/next arrows and fire-moment hints ([4f1940e](https://github.com/mikelgmh/BunDeck/commit/4f1940e56c99c3e1231529922ab6a90b7b62c0f1))
* **simhub-telemetry:** race telemetry from SimHub JSON feed with Windows-gated SimConnect status ([01303ea](https://github.com/mikelgmh/BunDeck/commit/01303eade623988a13f9834fe2257844f994e1b9))
* **telegram-bot:** send messages via the Telegram Bot API ([7dc14f7](https://github.com/mikelgmh/BunDeck/commit/7dc14f7ef0da443cfc897b4172e37e2f7954c3a1))
* **vlc-pro:** precise VLC control over its HTTP interface ([486156e](https://github.com/mikelgmh/BunDeck/commit/486156eb21297f8ecd51102ae7a8dc494bbba05e))
* **vtuber-studio:** control VTube Studio over its WebSocket API with graceful offline errors ([9c7e87d](https://github.com/mikelgmh/BunDeck/commit/9c7e87d2367f86101434c8051702d604e1620262))
* **wled:** add WLED strip LAN plugin with SmartHomeControl UI ([fae4815](https://github.com/mikelgmh/BunDeck/commit/fae4815842136ead9d5904c0ae5c075e88125dbb))

# [1.54.0](https://github.com/mikelgmh/BunDeck/compare/v1.53.0...v1.54.0) (2026-12-13)


### Bug Fixes

* **plugins:** resolve plugin/action names with app locale in drawer and settings ([7441c23](https://github.com/mikelgmh/BunDeck/commit/7441c2385e5f2cc9e50dd3dd29549c43629c9455))
* **web:** only square-crop raster images when canvas 2d exists ([3a7a9f6](https://github.com/mikelgmh/BunDeck/commit/3a7a9f632432b6d171091003bdee9b47d7af4396))
* **web:** whole-card drag for action rows, remove arrow reorder buttons ([05da45c](https://github.com/mikelgmh/BunDeck/commit/05da45c64800889f8fa93e082f90d56929ed538d))


### Features

* **ai-quick:** LibreTranslate translate, local summarize and OpenAI LLM prompt ([453c2ff](https://github.com/mikelgmh/BunDeck/commit/453c2ffbad11991e7e42feb8fad24103266d4029))
* **backup:** versioned snapshots with diff and per-page selective restore ([7642303](https://github.com/mikelgmh/BunDeck/commit/7642303d73e321f5a0ca16b545b467a21db1964c))
* **buttons:** maintenance mode (disabled flag, dry-run without deleting) ([a876a50](https://github.com/mikelgmh/BunDeck/commit/a876a504cc8eb923b3255ff2b5b88abc8ec61da8))
* **clipboard:** history search filters and unified deck search ([70c061b](https://github.com/mikelgmh/BunDeck/commit/70c061b118e59517e8bde1044ae83c2c7795a06c))
* **docker-dev:** container and compose control, GitHub dispatch and remote SSH ([1062716](https://github.com/mikelgmh/BunDeck/commit/1062716d35b96a8deef9e413b75c64c5055ea205))
* **editor:** probar button in ActionEditor via POST /api/v1/actions/execute ([4362612](https://github.com/mikelgmh/BunDeck/commit/43626126521aa0750079e66d83a2c39539792a40))
* **flow:** add persistent counter, random and multi-state cycle ([545971e](https://github.com/mikelgmh/BunDeck/commit/545971ead51529a34eaabfc77b3e60c8fefe5704))
* **flow:** add try/catch and wait-until nodes, rule ops and touch press/release ([3a4a057](https://github.com/mikelgmh/BunDeck/commit/3a4a057c9e68fa3b61f635466256c511c6f7e4ad))
* **flow:** visible if-else, wait-until, loop and try-catch actions ([8948c98](https://github.com/mikelgmh/BunDeck/commit/8948c98319eb0ced7bbcd5aa87bf42561d6bfda3))
* **gallery:** 1-click installable demo profile templates from seed specs ([5284aa4](https://github.com/mikelgmh/BunDeck/commit/5284aa4877feed1c6b78270fd95e2896cbb1cc36))
* **hotkey,type-text:** repeat support, press behavior metadata and submit-enter ([0dded12](https://github.com/mikelgmh/BunDeck/commit/0dded12f78eb20236c97852a55840f8ac8db5869))
* **hw:** add press feedback on physical Stream Deck keys ([2e15675](https://github.com/mikelgmh/BunDeck/commit/2e15675870205af1dbd54607caecc5db74563348)), closes [#2B5A3A](https://github.com/mikelgmh/BunDeck/issues/2B5A3A) [#86CBA5](https://github.com/mikelgmh/BunDeck/issues/86CBA5)
* **import:** drag-and-drop .streamDeckProfile onto web ([92f2c0e](https://github.com/mikelgmh/BunDeck/commit/92f2c0e29b89c554432de8dc6b428b9c83ea5ef0))
* **keylight:** Elgato Key Light power, brightness, temperature and presets ([3bd403b](https://github.com/mikelgmh/BunDeck/commit/3bd403b02caa7ef4c3a3c58b650ebbeb4a138883))
* **keys:** undo-redo plus copy-paste-duplicate across pages ([b457176](https://github.com/mikelgmh/BunDeck/commit/b45717649ed000d16a3418e20bf71472e7629dd7))
* **launchers-extra:** Epic, GOG and Xbox game launch beyond Steam ([bc16832](https://github.com/mikelgmh/BunDeck/commit/bc168324ea627e6b71115deb843c6212d6ec7ff0))
* **mqtt-generic:** dependency-free MQTT 3.1.1 publish and subscribe-once ([e9e69ed](https://github.com/mikelgmh/BunDeck/commit/e9e69ed36e8a5489c16520caaa65b7b82904cbcc))
* **obs:** dynamic transition/input lists, scene preview and richer status ([9a69729](https://github.com/mikelgmh/BunDeck/commit/9a6972963cce4ed3176c39b4de92154da8b83f8e))
* **office-capture:** Obsidian daily-note append, Notion paragraph and Todoist task ([d6405b8](https://github.com/mikelgmh/BunDeck/commit/d6405b88da9ff4dc5a491bdd20572539eb869c4e))
* **plugins:** add P0 system batch (power, display, net, push-to-talk) ([5ba3c16](https://github.com/mikelgmh/BunDeck/commit/5ba3c1635cba6f67137fe81f88f434b07619bfee))
* **plugins:** register p1-diff batch in loader, runner and seed with tests ([e72af5a](https://github.com/mikelgmh/BunDeck/commit/e72af5a73a584305d1704510830adf30069e6e31))
* **presenter:** PowerPoint/Slides slide control with timer and notes opener ([94ad3e0](https://github.com/mikelgmh/BunDeck/commit/94ad3e07bd2c22d3d3b2be6b47959d596c6270fc))
* **stats:** usage stats per key from press logs as inline help ([a4f026d](https://github.com/mikelgmh/BunDeck/commit/a4f026de331b1d046c5de08dc2b93d31a9a36bf4))
* **streaming-extra:** Kick live status, Streamlabs alerts and TikTok LIVE open ([d57c413](https://github.com/mikelgmh/BunDeck/commit/d57c413641ea57e069a53e289b04b3f0897f9127))
* **timer:** pomodoro states, pause/resume/toggle/reset and finish page-switch ([4457863](https://github.com/mikelgmh/BunDeck/commit/4457863721da04c9854b810aa35c0905abb4870b))
* **voice:** add local TTS and Whisper STT plugin ([fd2f94d](https://github.com/mikelgmh/BunDeck/commit/fd2f94d3ee1917eb934dd88482184753d675eae9))
* **web:** collapsible action rows with enable switch and per-row test ([895b467](https://github.com/mikelgmh/BunDeck/commit/895b4677ec445c6555fd8e86a3b849cb4ab18241))
* **web:** deck action keys render widget fontSize and colors ([55c321a](https://github.com/mikelgmh/BunDeck/commit/55c321a1e5f863ff5c25433e880262a6c553f0f4))
* **web:** grid keyboard shortcuts and search-first Esc in settings ([c01caa4](https://github.com/mikelgmh/BunDeck/commit/c01caa4b97eace0aec7e8412cc65c78b7a7c5e3c))
* **web:** icon picker recents, bilingual search, action suggestions, square crop ([356ddd7](https://github.com/mikelgmh/BunDeck/commit/356ddd7e3ce3bfbfe66fd86c903b24f22735d541))
* **web:** intent search in actions library and palette ([5b384ab](https://github.com/mikelgmh/BunDeck/commit/5b384abb6ffa80f5f98c754ad48aa16d72a502b1))
* **web:** mobile board switcher for touch use next to the PC ([7bf2963](https://github.com/mikelgmh/BunDeck/commit/7bf296344afe2578fce470a6b26e700eb0c91469))
* **web:** onboarding checklist as final welcome step ([cf031cc](https://github.com/mikelgmh/BunDeck/commit/cf031ccb66f9b834067607a2bdf7ffc9d1f90248))
* **web:** plugin settings reachable from unified settings modal ([93b9d60](https://github.com/mikelgmh/BunDeck/commit/93b9d60ff65e82c0ccdcca162f19ff62f37269f6))
* **web:** press/release key tabs, rule operations and live-display mappings ([11920f0](https://github.com/mikelgmh/BunDeck/commit/11920f0cfb1b200e141124d582da47052b5ced0c))
* **web:** track single-action runs from WS started/finished/error ([c246993](https://github.com/mikelgmh/BunDeck/commit/c24699399ce0d622d41b05446362186a584dd767))
* **window-manager:** add virtual-desktop and streaming/editing presets ([cce2834](https://github.com/mikelgmh/BunDeck/commit/cce2834f5695abe9065ba0e6cfd4654ba807c3f7))


### Performance Improvements

* **web:** window action library past 50 rows, catalog skeleton ([b687337](https://github.com/mikelgmh/BunDeck/commit/b687337fc53db039bb52306199830092a41e6c15))

# [1.53.0](https://github.com/mikelgmh/BunDeck/compare/v1.52.0...v1.53.0) (2026-12-12)


### Bug Fixes

* **hotkey:** soporte para Impr Pant y aviso de teclas del sistema ([1d3c3a2](https://github.com/mikelgmh/BunDeck/commit/1d3c3a2101eeee70e8953353568a0cd17e0ce324))
* **launcher:** compare X11 modifier state with KeyButMask API ([c8b72e3](https://github.com/mikelgmh/BunDeck/commit/c8b72e348965be415516c510037b1e0837a6ab8d))
* **launcher:** port macOS hotkey capture to core-graphics 0.23 API ([659d172](https://github.com/mikelgmh/BunDeck/commit/659d172ae250bc57a3cf2742aab5a553ffb8fe02))
* **web:** cerrar comilla en import de useMdiIcons ([ae65d93](https://github.com/mikelgmh/BunDeck/commit/ae65d93c88c8cc0559b07e0d2d1cc0f590be463e))


### Features

* **hotkey:** captura global via launcher (hook SO + push WS) ([1294d35](https://github.com/mikelgmh/BunDeck/commit/1294d3551378f0d30f5a5cddb63e6f14253f5f98))

# [1.52.0](https://github.com/mikelgmh/BunDeck/compare/v1.51.1...v1.52.0) (2026-12-12)


### Bug Fixes

* **web:** faster button marquee default and appearance speed control ([03d7300](https://github.com/mikelgmh/BunDeck/commit/03d73001d7b7ba417be37be62cf9308aa03f5411))


### Features

* **drawer:** match press-kind subtabs sizing to main inspector tabs ([0c543f0](https://github.com/mikelgmh/BunDeck/commit/0c543f02107e970ca08eb3b5e7a57c76653eb0d4))
* **hotkey:** grabacion de atajos estilo Discord en SchemaForm ([4bbf7d4](https://github.com/mikelgmh/BunDeck/commit/4bbf7d4c233a25def49693918d0213a02ea2260a))

## [1.51.1](https://github.com/mikelgmh/BunDeck/compare/v1.51.0...v1.51.1) (2026-12-12)


### Bug Fixes

* **key-appearance:** factory text style falls back to classic key sizes ([860f447](https://github.com/mikelgmh/BunDeck/commit/860f4471f72f5deb1168ee06e28f8ce055875641))
* **marquee:** re-measure on content size changes, not just box ([3f32dde](https://github.com/mikelgmh/BunDeck/commit/3f32dde635c20937b7e4f797ccb5d8986fc2fcc0))

# [1.51.0](https://github.com/mikelgmh/BunDeck/compare/v1.50.0...v1.51.0) (2026-12-11)


### Features

* **key-appearance:** top text, font controls with relief and marquee ([46b0313](https://github.com/mikelgmh/BunDeck/commit/46b03132c62a73f8d8e1e0b1317459ad31665e15))

# [1.50.0](https://github.com/mikelgmh/BunDeck/compare/v1.49.2...v1.50.0) (2026-12-11)


### Bug Fixes

* **macos:** clone menu items before moving into tray handle ([d2082f2](https://github.com/mikelgmh/BunDeck/commit/d2082f23531b0fd28698340efb39d0058b873227))
* **macos:** pass MenuIds instead of MenuItems to tray bridge thread ([5a56378](https://github.com/mikelgmh/BunDeck/commit/5a56378b97a67ebfbd2ba1d64db6d55275c97505))
* **macos:** return tray handle from macos build fn ([59550ba](https://github.com/mikelgmh/BunDeck/commit/59550ba386d289dcd6f640883a871367733a487b))


### Features

* **macos:** menu bar tray icon, no Dock icon ([7c79cc4](https://github.com/mikelgmh/BunDeck/commit/7c79cc445d770b888264dda313c3cd0cdf171e5e))

## [1.49.2](https://github.com/mikelgmh/BunDeck/compare/v1.49.1...v1.49.2) (2026-12-11)


### Bug Fixes

* **macos:** daemon startup from .app and cross-platform auto-open ([355f317](https://github.com/mikelgmh/BunDeck/commit/355f3178c1b25c5a0f919180ab69d65d24b01ecd))

## [1.49.1](https://github.com/mikelgmh/BunDeck/compare/v1.49.0...v1.49.1) (2026-12-11)


### Bug Fixes

* **hw:** auto-reconnect StreamDeck after KVM switch ([9effac6](https://github.com/mikelgmh/BunDeck/commit/9effac678a41a9910ce2c9d51b5809ed4d6c2d52))

# [1.49.0](https://github.com/mikelgmh/BunDeck/compare/v1.48.0...v1.49.0) (2026-12-11)


### Features

* **homeassistant:** add realtime state sync via websocket watcher ([8923fef](https://github.com/mikelgmh/BunDeck/commit/8923fefcfd6cf062f807e4dc3261ecabcfa2ffba))

# [1.48.0](https://github.com/mikelgmh/BunDeck/compare/v1.47.0...v1.48.0) (2026-12-10)


### Bug Fixes

* **ci:** el disparo manual resuelve y publica version como un push ([86249e0](https://github.com/mikelgmh/BunDeck/commit/86249e0468fab71d2724d99ee99cb5280a774b40))
* **ci:** resolver siempre el ultimo Node 22 en setup-node ([7e435c5](https://github.com/mikelgmh/BunDeck/commit/7e435c5f9ac1e46b7545357bee0227f6ed9cc37a))
* **ci:** usar macos-15 para darwin-arm64 (macos-14 retirado el 2-nov-2026) ([0d159cc](https://github.com/mikelgmh/BunDeck/commit/0d159cc6a936496c6e3db3cffa5758107916d00f))
* **hw:** los iconos de aspecto que el selector ofrece pintan en la Stream Deck ([5636126](https://github.com/mikelgmh/BunDeck/commit/56361263aa9603ad5b9e9fcb8f7bef713b563458))
* **web:** permitir añadir/borrar/reordenar acciones tras la primera ([f08c6ce](https://github.com/mikelgmh/BunDeck/commit/f08c6ce1bcd4dd51e93d49c9a4403d5bbc33ad0f))


### Features

* **button-lock:** spinner y bloqueo por tecla hasta completar acciones ([eae6b92](https://github.com/mikelgmh/BunDeck/commit/eae6b920bfb7acd75523ad1d8a04391323756e7b))
* **macos:** soporte ARM64 nativo y dmg instalable ([86fba5e](https://github.com/mikelgmh/BunDeck/commit/86fba5ed5795c23df8fd8a2252af54f277c228c3))

# [1.47.0](https://github.com/mikelgmh/BunDeck/compare/v1.46.0...v1.47.0) (2026-12-10)


### Bug Fixes

* **homeassistant:** sin entidad no hay preset y el par generico no se clava en dominios sin on/off ([fbc19e9](https://github.com/mikelgmh/BunDeck/commit/fbc19e96bd9871072c601a907d7093b29a28a885))


### Features

* **mdi:** catalogo completo de Material Design Icons bajo demanda ([acd4d0b](https://github.com/mikelgmh/BunDeck/commit/acd4d0b4e147bd02ea873d6a92de2ed520e6eba3))

# [1.46.0](https://github.com/mikelgmh/BunDeck/compare/v1.45.1...v1.46.0) (2026-12-10)


### Bug Fixes

* **launcher:** verify embedded frontend after API check on update ([af26b70](https://github.com/mikelgmh/BunDeck/commit/af26b7028d3c54602b3bf4ddc03a195241a11232))


### Features

* **homeassistant:** acciones dinámicas por dominio y controles visuales en el inspector ([dfc596a](https://github.com/mikelgmh/BunDeck/commit/dfc596a1886617856ea7c3be0f415c793d8680f4))
* **tuya,tapo:** controles visuales en el inspector como en Home Assistant ([84a96e0](https://github.com/mikelgmh/BunDeck/commit/84a96e0bfeb854d7184c70b07e897eb80e061bbe))

## [1.45.1](https://github.com/mikelgmh/BunDeck/compare/v1.45.0...v1.45.1) (2026-12-10)


### Bug Fixes

* **launcher:** resolve install root when running from versions/<ver> ([6e8815d](https://github.com/mikelgmh/BunDeck/commit/6e8815d73c751b6fbfb0628a33d466af6a0ccf78)), closes [#6](https://github.com/mikelgmh/BunDeck/issues/6)

# [1.45.0](https://github.com/mikelgmh/BunDeck/compare/v1.44.4...v1.45.0) (2026-12-10)


### Bug Fixes

* **daemon:** make LAN WS quarantine tests resilient to VPN interfaces ([940fa9d](https://github.com/mikelgmh/BunDeck/commit/940fa9db37e0543d147bc2b3d453b597ae32a322))


### Features

* **icons:** add Material Design Icons (MDI) to icon pickers ([b05c56d](https://github.com/mikelgmh/BunDeck/commit/b05c56dcf2c2be0df04c35c7d6c7dfb7c1083c6d))
* **tray:** feedback visible al buscar actualizaciones ([c79db6a](https://github.com/mikelgmh/BunDeck/commit/c79db6aeaeaa7794db77f2464b8353453e50a3f3))

## [1.44.4](https://github.com/mikelgmh/BunDeck/compare/v1.44.3...v1.44.4) (2026-12-10)


### Bug Fixes

* **instalacion:** el daemon resuelve el payload versionado desde el shim estable ([99c1599](https://github.com/mikelgmh/BunDeck/commit/99c15995bd4cc5a119befb87f4c7a8025a1b5740))

## [1.44.3](https://github.com/mikelgmh/BunDeck/compare/v1.44.2...v1.44.3) (2026-12-10)


### Bug Fixes

* **ha:** variable por entidad y lectura asentada tras actuar ([0037613](https://github.com/mikelgmh/BunDeck/commit/00376133d7b7bfb190d732b34c932ed058ae35f6))

## [1.44.2](https://github.com/mikelgmh/BunDeck/compare/v1.44.1...v1.44.2) (2026-12-09)


### Bug Fixes

* **firewall:** loopback por defecto + shim estable anti-prompt ([631364f](https://github.com/mikelgmh/BunDeck/commit/631364f88d378cd2e0e59dd23be056444c6f931f))

## [1.44.1](https://github.com/mikelgmh/BunDeck/compare/v1.44.0...v1.44.1) (2026-12-09)


### Bug Fixes

* **web:** update download latch + themed progress + reload after apply ([4691347](https://github.com/mikelgmh/BunDeck/commit/4691347fce2b0cad0cae992d1e6d04631ecb360b))

# [1.44.0](https://github.com/mikelgmh/BunDeck/compare/v1.43.0...v1.44.0) (2026-12-09)


### Features

* **plugins:** chequeo de updates y override de built-ins ([4f55bc8](https://github.com/mikelgmh/BunDeck/commit/4f55bc8384c9fbe89a687aaba20488e19059f0e7))

# [1.43.0](https://github.com/mikelgmh/BunDeck/compare/v1.42.2...v1.43.0) (2026-12-09)


### Features

* **ha:** apariencia condicional por dominio (switch/cover/clima) + discreteState real ([e007135](https://github.com/mikelgmh/BunDeck/commit/e007135b4a06273961436f413e120864ff913375))

## [1.42.2](https://github.com/mikelgmh/BunDeck/compare/v1.42.1...v1.42.2) (2026-12-09)


### Bug Fixes

* **relay:** auto-recuperación de auth del daemon tras un wipe del relay ([afc0cd5](https://github.com/mikelgmh/BunDeck/commit/afc0cd5ec265baa1d8160d0fd2b4e632ce2d8994))

## [1.42.1](https://github.com/mikelgmh/BunDeck/compare/v1.42.0...v1.42.1) (2026-12-06)


### Bug Fixes

* **tapo:** diagnostico KLAP accionable (1003) con causa real + ruta oficial Third-Party Compatibility ([9c2c816](https://github.com/mikelgmh/BunDeck/commit/9c2c8167e7c37903688ae3ba49b0b314132cbbbf))

# [1.42.0](https://github.com/mikelgmh/BunDeck/compare/v1.41.0...v1.42.0) (2026-12-06)


### Features

* **tapo:** integracion Tapo local estilo HA (email+password, sin QR) + tests ([f369d99](https://github.com/mikelgmh/BunDeck/commit/f369d991bc16e85f3f73f70906a3fad6c6abf151))

# [1.41.0](https://github.com/mikelgmh/BunDeck/compare/v1.40.0...v1.41.0) (2026-12-06)


### Bug Fixes

* **tuya:** quitar placeholder del selector de color (rompia plugin-i18n-fields en==es) ([cbe9bfb](https://github.com/mikelgmh/BunDeck/commit/cbe9bfbca25e1d8e5fb598ed4ae8a0ea041fd206))


### Features

* **smart-home:** apilar controles repetidos, sliders/color en Tuya y variables on/off (tuya/hue/govee/HA) ([fb15e73](https://github.com/mikelgmh/BunDeck/commit/fb15e739d1c5e55b94473315ba29c2881408e8a8)), closes [#rrggbb](https://github.com/mikelgmh/BunDeck/issues/rrggbb)

# [1.40.0](https://github.com/mikelgmh/BunDeck/compare/v1.39.1...v1.40.0) (2026-12-06)


### Features

* **tuya:** vinculacion QR en el dialogo de ajustes (fuera de acciones) ([6a0fdf0](https://github.com/mikelgmh/BunDeck/commit/6a0fdf042fc153d61158091ae5a7b9db3f5c9d52))

## [1.39.1](https://github.com/mikelgmh/BunDeck/compare/v1.39.0...v1.39.1) (2026-12-06)


### Bug Fixes

* **plugins:** el toggle de instalados vuelve a funcionar en builtins ([bb09b50](https://github.com/mikelgmh/BunDeck/commit/bb09b50fd124a5898a97933ef65389144488e768))

# [1.39.0](https://github.com/mikelgmh/BunDeck/compare/v1.38.1...v1.39.0) (2026-12-06)


### Bug Fixes

* **tests:** aislar DB por fichero frente al mock global compartido ([9a4a71f](https://github.com/mikelgmh/BunDeck/commit/9a4a71f89aebe92a01c22139b991ec9612709683))


### Features

* **tuya:** vinculacion por QR estilo HA (Device Sharing) sin proyecto IoT ([f573251](https://github.com/mikelgmh/BunDeck/commit/f573251a3440103ec930d5d35ad9437e0f9624ce))

## [1.38.1](https://github.com/mikelgmh/BunDeck/compare/v1.38.0...v1.38.1) (2026-12-06)


### Bug Fixes

* **streamdeck:** no mostrar aviso USB/HID en equipos sin hardware ([9c7fd63](https://github.com/mikelgmh/BunDeck/commit/9c7fd630d360d5a23477f4467617857224ca159d))

# [1.38.0](https://github.com/mikelgmh/BunDeck/compare/v1.37.1...v1.38.0) (2026-12-05)


### Bug Fixes

* **ci:** build matrix fail-fast false y pinear macos-15 ante capacity de runners arm64 ([d085ca2](https://github.com/mikelgmh/BunDeck/commit/d085ca281b96b7b95e0e5c6bb3751278663a4f90))
* **daemon:** retry StreamDeck autostart con backoff y reset de cache Elgato ([910d3e3](https://github.com/mikelgmh/BunDeck/commit/910d3e3bea8ba46d87dbdd3e7362e9bd05c2abc0))
* **i18n:** localize launcher logs and default seed to English (fixes [#3](https://github.com/mikelgmh/BunDeck/issues/3)) ([2a870f9](https://github.com/mikelgmh/BunDeck/commit/2a870f90b3366bdd51716ab2c6edf373278bb3a6))
* **web:** icon picker base guarda inmediato para no perder icono ([648da42](https://github.com/mikelgmh/BunDeck/commit/648da427269d70cf3a2c8ba07fa9e6d534fd3b46))


### Features

* **web:** aviso HID ocupado no bloqueante y reconexion StreamDeck tras cerrar app oficial ([0c7eda0](https://github.com/mikelgmh/BunDeck/commit/0c7eda051e35914d785daa7894a29ea6374b661d))

## [1.37.1](https://github.com/mikelgmh/BunDeck/compare/v1.37.0...v1.37.1) (2026-12-03)


### Bug Fixes

* **web:** hide hook perm pill and use theme accent for keypad pills ([09e7d87](https://github.com/mikelgmh/BunDeck/commit/09e7d8744fcaff560f95d5755b1fc680ceb5815d))

# [1.37.0](https://github.com/mikelgmh/BunDeck/compare/v1.36.1...v1.37.0) (2026-12-03)


### Bug Fixes

* **launcher:** adapt evdev 0.12 API in linux mouse detection ([e973f02](https://github.com/mikelgmh/BunDeck/commit/e973f02fee1c2d2237fa495994cd01df2da3c4a3))


### Features

* **devices:** per-device add page button for hardware keypads ([6927625](https://github.com/mikelgmh/BunDeck/commit/692762594ac60549e2574b9813b93f55dbdbb524))
* **keypads:** hardware keypad support via bundeck-input helper ([7b9aee5](https://github.com/mikelgmh/BunDeck/commit/7b9aee5f3df5df93678d90c3c0d66243cec30b6d))
* system notifications, atomic schema params, sticky Actions header ([33d0228](https://github.com/mikelgmh/BunDeck/commit/33d0228e37639a9230c40c22c5341b2bfb14330c))

## [1.36.1](https://github.com/mikelgmh/BunDeck/compare/v1.36.0...v1.36.1) (2026-12-02)


### Bug Fixes

* **web:** update dialog download button, nav progress ring and restart spinner ([37aaba3](https://github.com/mikelgmh/BunDeck/commit/37aaba389f8ff314f124a41c3a0d14c333d87f05))

# [1.36.0](https://github.com/mikelgmh/BunDeck/compare/v1.35.0...v1.36.0) (2026-12-02)


### Bug Fixes

* **storybook:** wrap stories in .bundeck scope so component styles apply ([996844f](https://github.com/mikelgmh/BunDeck/commit/996844f6a0c56b855f662d1ebe8008caf919e79e))
* **web:** update dialog footer with quiet check left and single contextual primary right ([68d6ebb](https://github.com/mikelgmh/BunDeck/commit/68d6ebbe41a27b7b91ae808b30cfbf1c68758967))
* **web:** update modal single-column layout, nav badge for available updates, restart spinner that survives reload ([57a8e20](https://github.com/mikelgmh/BunDeck/commit/57a8e20e0d048c26c106739c1edc85d3abbe346e))


### Features

* **storybook:** TopNavBar with update badge in context, two-state badge stories ([97d5fd1](https://github.com/mikelgmh/BunDeck/commit/97d5fd12afb7f8c980eb5dd91343b70c5b100fb7))
* **web:** circular download progress ring with centered percentage in nav badge ([f06eca6](https://github.com/mikelgmh/BunDeck/commit/f06eca602d31572f9d16b9516ff3aef4267ed451))
* **web:** nav update badge shows download spinner with percentage until staged ([ac88730](https://github.com/mikelgmh/BunDeck/commit/ac887305caa5f1db104a407757be3777097e3f3d))
* **web:** storybook with update dialog, nav badge, about versions and widget states ([5acf7a2](https://github.com/mikelgmh/BunDeck/commit/5acf7a2c3af59ec77fc912e425812b478ea14cf8))

# [1.35.0](https://github.com/mikelgmh/BunDeck/compare/v1.34.1...v1.35.0) (2026-12-02)


### Bug Fixes

* **web:** free-mode widgets never clip at 1x1, marquee for long text, tiered disclosure ([380df18](https://github.com/mikelgmh/BunDeck/commit/380df18fb1be4b73373980068429994a04509c98))


### Features

* localized seed profiles (ES/EN) honoring user language, never overwriting customizations ([d3ba231](https://github.com/mikelgmh/BunDeck/commit/d3ba2316944a39f8d52048af0774bcbfe6069837))

## [1.34.1](https://github.com/mikelgmh/BunDeck/compare/v1.34.0...v1.34.1) (2026-12-02)


### Bug Fixes

* **installer:** close outer quote in cmd /c version check so output file is created ([4e4c4a9](https://github.com/mikelgmh/BunDeck/commit/4e4c4a90522c7b7b0419b9491fc171e75fd24add))

# [1.34.0](https://github.com/mikelgmh/BunDeck/compare/v1.33.0...v1.34.0) (2026-12-02)


### Bug Fixes

* baked version verification, --version flags, visible current/active mismatch, installer restartreplace, launcher reinstall hint ([796ef14](https://github.com/mikelgmh/BunDeck/commit/796ef1466fe11d9f4d40432580e75e47b4c099e3))
* **ci:** quote release workflow step name containing colon ([f8a7026](https://github.com/mikelgmh/BunDeck/commit/f8a70260aaaff2e536d38a97971571e12d342156))
* drop stale 2.0 from about title ([ff1eea2](https://github.com/mikelgmh/BunDeck/commit/ff1eea2b23f111b06dc04cc2c8508cf05086ef0e))
* **installer:** rename Out variable conflicting with Pascal reserved word ([69e58fb](https://github.com/mikelgmh/BunDeck/commit/69e58fb899472caae4192f2075ed86b7517cd9e2))


### Features

* atomic versioned fresh installs, launcher fail-loud on stale binary, post-install version verification ([0a11a0f](https://github.com/mikelgmh/BunDeck/commit/0a11a0fa85da570bd7455f9e2d9792c84e74d3f8))

# [1.33.0](https://github.com/mikelgmh/BunDeck/compare/v1.32.0...v1.33.0) (2026-12-02)


### Features

* 3 seed profiles, full plugin EN/ES i18n, Behaviour cleanup, Devices UX fix, anti-zombie startup guard ([d482485](https://github.com/mikelgmh/BunDeck/commit/d482485a091a2482d9c964bbc552a9086ef04c9b))

# [1.32.0](https://github.com/mikelgmh/BunDeck/compare/v1.31.0...v1.32.0) (2026-12-02)


### Bug Fixes

* **launcher:** apply gate waits for managed API+WS+embedded, never :4321 ([e3c1261](https://github.com/mikelgmh/BunDeck/commit/e3c12611cd0162c5a9827b2ce32a8eedd892ed2f))
* **launcher:** managed apply must not wait on dev Astro :4321 ([3974131](https://github.com/mikelgmh/BunDeck/commit/39741312c8c1c8ec6a950b94d4c7e5d96d3b3bfb))


### Features

* **updates:** never auto-apply, badge in top nav ([c12bb3f](https://github.com/mikelgmh/BunDeck/commit/c12bb3f1f9ac01042272f9d4a8f61e2cffa6f0fa))
* **web:** track forced update with spinner until reconnect confirms version ([87b9d4e](https://github.com/mikelgmh/BunDeck/commit/87b9d4e3222152f7f9ffefd5c1330b3602ce547c))

# [1.31.0](https://github.com/mikelgmh/BunDeck/compare/v1.30.2...v1.31.0) (2026-12-02)


### Bug Fixes

* **launcher:** harden self-update against active.json corruption and double-click races ([3f1525f](https://github.com/mikelgmh/BunDeck/commit/3f1525fcb2b330528f65857f0b1069cffb072805))
* remote reorder wiping buttons, duplicate pages on create ([16d1c62](https://github.com/mikelgmh/BunDeck/commit/16d1c62d680695c698e421308e3a09fad0437598))


### Features

* **launcher:** replace GPUI panel with headless tray, updates move to web ([88263b9](https://github.com/mikelgmh/BunDeck/commit/88263b9099bc1786fe97c86ff22f0359b6891e56))

## [1.30.2](https://github.com/mikelgmh/BunDeck/compare/v1.30.1...v1.30.2) (2026-12-01)


### Bug Fixes

* **web:** barra superior del kiosco no ocupa todo el alto en movil vertical ([a8089d1](https://github.com/mikelgmh/BunDeck/commit/a8089d15f2fefd2be4e992ef6d9c4cf4353db66b))

## [1.30.1](https://github.com/mikelgmh/BunDeck/compare/v1.30.0...v1.30.1) (2026-12-01)


### Bug Fixes

* **web:** English-first UI copy with Spanish fallback ([63dd54e](https://github.com/mikelgmh/BunDeck/commit/63dd54e517abc8323cd984470ff2d72f79de2e55))

# [1.30.0](https://github.com/mikelgmh/BunDeck/compare/v1.29.2...v1.30.0) (2026-12-01)


### Bug Fixes

* **site:** cache headers for security page, styles and app.js ([25ed1a1](https://github.com/mikelgmh/BunDeck/commit/25ed1a127e620a3d2799b2cb27cba104fdb18559))
* **site:** match security section to approved mock (896px column, Inter/JetBrains Mono, hairline bento) ([a85a611](https://github.com/mikelgmh/BunDeck/commit/a85a611f1c9acef0a244e8cc2cf357bb4b82cb1f))
* **site:** rebuild security section to match approved editorial mock ([b1491c4](https://github.com/mikelgmh/BunDeck/commit/b1491c40c123be24ccb98112bc19bd7424b6f0c4))
* **site:** refresh security section, keep light palette ([f525523](https://github.com/mikelgmh/BunDeck/commit/f525523d1fa6b7df9463550b6bcbf7c8de0e947f))
* **site:** stack security section title above content on all viewports ([8dea65b](https://github.com/mikelgmh/BunDeck/commit/8dea65bd955132bbde9169425980130824fb589c))


### Features

* **daemon:** ship native HID prebuilds so StreamDeck works in prod builds ([54549a9](https://github.com/mikelgmh/BunDeck/commit/54549a9689ad1304254f9b144c27973085054d55))
* plugin defaults Tier 1+2, launcher service toggles, file-dialog, auto label/icon, drop waitMs, hide container actions ([6857027](https://github.com/mikelgmh/BunDeck/commit/6857027ef88781126709a356aa4040daa06454e1))

## [1.29.2](https://github.com/mikelgmh/BunDeck/compare/v1.29.1...v1.29.2) (2026-11-29)


### Bug Fixes

* **launcher:** evita bucle aplicar-reiniciar tras auto-update ([18aebe4](https://github.com/mikelgmh/BunDeck/commit/18aebe43c65b5b7eddac955fe78894e1221cdc9f))

## [1.29.1](https://github.com/mikelgmh/BunDeck/compare/v1.29.0...v1.29.1) (2026-11-29)


### Bug Fixes

* **web:** radios con daisyUI, paginacion en Registro y QR por defecto en local ([735a667](https://github.com/mikelgmh/BunDeck/commit/735a667d666790a4d5890766bd5573de15ba3509))

# [1.29.0](https://github.com/mikelgmh/BunDeck/compare/v1.28.0...v1.29.0) (2026-11-28)


### Features

* **site:** pagina Security (E2E, relay, auditabilidad) + Features compacta con catalogo completo ([d0c40cc](https://github.com/mikelgmh/BunDeck/commit/d0c40cc2422f01b4a95866a8907f006e9df0bdc4))

# [1.28.0](https://github.com/mikelgmh/BunDeck/compare/v1.27.0...v1.28.0) (2026-11-28)


### Bug Fixes

* **logs:** registros por boton/accion + paginacion y UX rehecha ([325fac6](https://github.com/mikelgmh/BunDeck/commit/325fac68c29540773711ba687b5b5b2f98c80dd4))
* **relay:** sesiones sobreviven al redespliegue + auto-reintento ([3e2ddde](https://github.com/mikelgmh/BunDeck/commit/3e2ddded6fdd8e878ac84228e29e57c56ba92bb8))
* **spotify:** acciones usan el token del plugin, no campo propio ([f583906](https://github.com/mikelgmh/BunDeck/commit/f58390651be0bd264334e5431f4b76f728505a98))
* **spotify:** captura via fetch-res + POST con timeouts y errores visibles ([d70cf70](https://github.com/mikelgmh/BunDeck/commit/d70cf70c6264a6600c7c3d1e6771add0fb5c7b38))
* **web:** re-sync de apariencia tras reconexion WS ([a5f6892](https://github.com/mikelgmh/BunDeck/commit/a5f68926bb65fb06761f605cc5dc648e145ed1d9))


### Features

* **mcp:** 28 tools nuevas hasta v2.3.0 (aspecto, controles, webhooks, press-logs, display, prefs, catalogo, grid, variables) ([d726ed4](https://github.com/mikelgmh/BunDeck/commit/d726ed49a4abfdc5878b7433c167a95fed16c0de))
* **webhooks:** endpoints LAN con token que ejecutan listas de acciones ([67b7967](https://github.com/mikelgmh/BunDeck/commit/67b7967eb6092413de85b6cf1ffd12a9c25955ff))

# [1.27.0](https://github.com/mikelgmh/BunDeck/compare/v1.26.0...v1.27.0) (2026-11-28)


### Features

* **actions,ha,logs,kiosk:** racionalizacion solo-libre + fixes UX ([de860aa](https://github.com/mikelgmh/BunDeck/commit/de860aa8454036ea707aa46c48a811328f32b4e6))
* **spotify,launcher:** ventana propia de login via webview + Electrobun queda dev ([c6778ec](https://github.com/mikelgmh/BunDeck/commit/c6778ec75e1047b26855d924c85938587a28622d))

# [1.26.0](https://github.com/mikelgmh/BunDeck/compare/v1.25.2...v1.26.0) (2026-11-28)


### Features

* **i18n,display:** ingles por defecto con autodeteccion + dim desactivado por defecto ([ed7832d](https://github.com/mikelgmh/BunDeck/commit/ed7832dc7d63af682c6fa7745d7ce13a607902c0))
* **startup:** autostart + pestana Ajustes + iniciar minimizado por defecto ([1a5ccca](https://github.com/mikelgmh/BunDeck/commit/1a5cccac9e069f89b7055fad86d8e2ab7b85048e))

## [1.25.2](https://github.com/mikelgmh/BunDeck/compare/v1.25.1...v1.25.2) (2026-11-28)


### Bug Fixes

* **launcher-tests:** CI verde en ubuntu y windows ([f973f9c](https://github.com/mikelgmh/BunDeck/commit/f973f9c554dfe92f398f6af5cdd6927331958fb3))
* **launcher:** self-update sin falsa doble instancia y cierre completo del stack ([a14c333](https://github.com/mikelgmh/BunDeck/commit/a14c333dd3407238ad6b053a4f04626511a9dd9b))

## [1.25.1](https://github.com/mikelgmh/BunDeck/compare/v1.25.0...v1.25.1) (2026-11-27)


### Bug Fixes

* **security:** corrige hallazgos CodeQL security-and-quality ([b6d5d9f](https://github.com/mikelgmh/BunDeck/commit/b6d5d9fe0c93abc86a274a0aab30130fe576fdb9))

# [1.25.0](https://github.com/mikelgmh/BunDeck/compare/v1.24.0...v1.25.0) (2026-11-27)


### Bug Fixes

* **web:** clic en edicion, animaciones de datos y padding del kiosco ([6aae681](https://github.com/mikelgmh/BunDeck/commit/6aae681e89d2f9551d88c5a18b46818e8ccbb13d))


### Features

* **daemon:** parametro carouselMs en los schemas de superficie de widgets ([d759533](https://github.com/mikelgmh/BunDeck/commit/d75953345b7ff9a546f96d009e7279ddf1fd7005))
* **web:** infraestructura compartida de widgets del modo libre ([d161416](https://github.com/mikelgmh/BunDeck/commit/d161416902be8b49b5b26f6e4f5ff7cd35c320cd))
* **web:** rediseno de los 12 widgets del modo libre ([144d248](https://github.com/mikelgmh/BunDeck/commit/144d2481bca52b2bda96a6cc57e0b39900d9b44d))

# [1.24.0](https://github.com/mikelgmh/BunDeck/compare/v1.23.0...v1.24.0) (2026-11-27)


### Bug Fixes

* **relay:** separa rate-limit WS en buckets control/datos con fail-fast 429 ([303627b](https://github.com/mikelgmh/BunDeck/commit/303627b6cbf44ebea03577e32c554caa594208b5))
* **test:** elimina flake de hw-repaint-coalescing en CI ([433e3fc](https://github.com/mikelgmh/BunDeck/commit/433e3fcb1576799592b8ec5f20efd3ef25c15a59))


### Features

* **free:** volumen por gesto, persistencia solo gestual y 404/400 en PUT ([ae9db9d](https://github.com/mikelgmh/BunDeck/commit/ae9db9d145ae724c587e32b0a17f577cdeb77fc8))

# [1.23.0](https://github.com/mikelgmh/BunDeck/compare/v1.22.2...v1.23.0) (2026-11-27)


### Bug Fixes

* **ci:** instala deps del relay y ejecuta sus tests en el pipeline ([fd0b88b](https://github.com/mikelgmh/BunDeck/commit/fd0b88b47757fe46937acdeead7225d404192a40))


### Features

* **remote:** auth del relay por dispositivo con claim automatico ([bac5c50](https://github.com/mikelgmh/BunDeck/commit/bac5c5070f6da9e46eebe16ed90657d3b0ec8500))

## [1.22.2](https://github.com/mikelgmh/BunDeck/compare/v1.22.1...v1.22.2) (2026-11-27)


### Bug Fixes

* **launcher:** auto-apply updates, single-instance prompt, tray persistence, tests and CI ([b9e5018](https://github.com/mikelgmh/BunDeck/commit/b9e5018b99795b19e34759519d6f910a3878f5f6))

## [1.22.1](https://github.com/mikelgmh/BunDeck/compare/v1.22.0...v1.22.1) (2026-11-26)


### Bug Fixes

* dedupe dynamic polls and identify action errors ([b3c5168](https://github.com/mikelgmh/BunDeck/commit/b3c51687f2b8f0083bed69653df3e3a3afc963fd))

# [1.22.0](https://github.com/mikelgmh/BunDeck/compare/v1.21.0...v1.22.0) (2026-11-26)


### Features

* add interactive widgets and harden feedback ([dfcf1b8](https://github.com/mikelgmh/BunDeck/commit/dfcf1b899d3c191d52c875a8611c84091c5d3056))

# [1.21.0](https://github.com/mikelgmh/BunDeck/compare/v1.20.0...v1.21.0) (2026-11-26)


### Bug Fixes

* **lan:** modal sin hueco, probe via apiPort y puerto UI correcto en dev ([c44c165](https://github.com/mikelgmh/BunDeck/commit/c44c1657f952d5b7b4c652b2c87e5017eda7897b))
* **security:** handoff LAN post-aprobacion, sin invite pre-aprobacion ([16e6ec0](https://github.com/mikelgmh/BunDeck/commit/16e6ec06cfe05cc4636dc5c6743228541cd877bd))


### Features

* **relay:** boton manual Abrir version local en la waiting ([a53c518](https://github.com/mikelgmh/BunDeck/commit/a53c5187d2176f69f43acfe0b4da977a80c44efd))

# [1.20.0](https://github.com/mikelgmh/BunDeck/compare/v1.19.0...v1.20.0) (2026-11-26)


### Bug Fixes

* **relay:** puentes /s/ aceptados en onTunnelBridgeOpen + etiqueta honesta del pilotito ([8b4ad3b](https://github.com/mikelgmh/BunDeck/commit/8b4ad3b533aec38b5f9482c55bd6de9e6799a8d3))


### Features

* **kiosco:** dialogo de historial con UX de modales y IPs probadas visibles ([70c2a0d](https://github.com/mikelgmh/BunDeck/commit/70c2a0dc7c200d260ba9c8c8e6b17c27fa6d7418))
* **kiosco:** pilotito clicable con historial de conexion y waiting LAN visible ([52bf7fe](https://github.com/mikelgmh/BunDeck/commit/52bf7fe9da0e8d1a4a2fc39c48837dc907126c46))

# [1.19.0](https://github.com/mikelgmh/BunDeck/compare/v1.18.0...v1.19.0) (2026-11-26)


### Features

* **relay:** split-token sid en URL mas secreto en cookie HttpOnly ([ddbca68](https://github.com/mikelgmh/BunDeck/commit/ddbca68eca7accd82aa61c10c823308ece5e1d79))

# [1.18.0](https://github.com/mikelgmh/BunDeck/compare/v1.17.0...v1.18.0) (2026-11-26)


### Features

* **kiosco:** barra inferior flotante y dialogo de conexion redisenado ([703103d](https://github.com/mikelgmh/BunDeck/commit/703103da8b551aab5e52fa9940da82ff9a312204))
* **remote:** fast-path LAN con auto-redirect pre-aprobacion y paso de kiosco honesto ([09ffa8f](https://github.com/mikelgmh/BunDeck/commit/09ffa8ff66ba480c0b4276edb7c7e346f2a7596c))

# [1.17.0](https://github.com/mikelgmh/BunDeck/compare/v1.16.0...v1.17.0) (2026-11-26)


### Bug Fixes

* **daemon:** ActionRunner usa el VariableStore compartido (sin cachés divergentes) ([7e88b8e](https://github.com/mikelgmh/BunDeck/commit/7e88b8ea27047daa9e84e690cd9f458a4d005201))
* **db:** WAL + busy_timeout + synchronous NORMAL ([ebc4c52](https://github.com/mikelgmh/BunDeck/commit/ebc4c5252b080b9c2978befded74fe8714a60827))
* **discord:** AUTHENTICATE idempotente en conexion reutilizada ([d0d5760](https://github.com/mikelgmh/BunDeck/commit/d0d5760cb9ba19e7a5d5685d95abcfe43ca457f8))
* **discord:** mute determinista al primer intento + errores visibles ([ef1ab6b](https://github.com/mikelgmh/BunDeck/commit/ef1ab6bf177d75299231ce1e0d1f275d9400218e))
* **relay:** el watcher de web-dist vigilaba una ruta inexistente y la UI remota quedaba obsoleta ([f90257b](https://github.com/mikelgmh/BunDeck/commit/f90257bf5ff5c1784fa74d90923b419c8c51ef36))
* **tests:** aislar data-dir en plugin-loader/hw-coalesce/plugin-install con claimDataDir ([69d4ad1](https://github.com/mikelgmh/BunDeck/commit/69d4ad1c7c2926f1efeef1e4597bf38446ae79e6))


### Features

* **aspecto:** variables expuestas por acciones + condiciones simples ([0071bff](https://github.com/mikelgmh/BunDeck/commit/0071bff5343a8cf28785e9ff05417b7955e9ae97))
* **dev:** watcher de web/src reconstruye web-dist al guardar ([42e8eea](https://github.com/mikelgmh/BunDeck/commit/42e8eea74af35af9a3faa3e2b86f28e68ba72c03))
* variables en vivo con tipo, presets de aspecto y color libre por condición ([ba9b48b](https://github.com/mikelgmh/BunDeck/commit/ba9b48bf9f6d196bf56b8fdb3016ec7851c6d20d)), closes [#rrggbb](https://github.com/mikelgmh/BunDeck/issues/rrggbb)


### Performance Improvements

* **hw:** coalescing+backoff en repaints HID ([5de2454](https://github.com/mikelgmh/BunDeck/commit/5de2454c19aa05bb517e4f8a22a57da97a7aee96))
* **hw:** repaint diferencial por boton + cache de imagenes ([74730aa](https://github.com/mikelgmh/BunDeck/commit/74730aa71bb94ff2828b2f66acedd5c052bd840a))
* **hw:** status sin spawn si ya conectado + TTL 30s ([97ac459](https://github.com/mikelgmh/BunDeck/commit/97ac4596ca9b18a29c21fb5458ce757c97582361))
* **tunel:** sin trompicones por relay ([7df5e9f](https://github.com/mikelgmh/BunDeck/commit/7df5e9f76623bc790847c5ca6b3bf2e54cae5086))

# [1.16.0](https://github.com/mikelgmh/BunDeck/compare/v1.15.0...v1.16.0) (2026-11-25)


### Bug Fixes

* **discord:** callback y modal distinguen token de RPC ([254b3b2](https://github.com/mikelgmh/BunDeck/commit/254b3b2343aa40425c2d7d4f7012d5266fb44dde))
* **discord:** diagnostico auto-entrega y header Private-Network ([461c84d](https://github.com/mikelgmh/BunDeck/commit/461c84dad9074eff2ee8a393f56b7ead678b62a3))
* **discord:** redirect https por defecto y estado real en ajustes ([90128a2](https://github.com/mikelgmh/BunDeck/commit/90128a26267e06ab7c6d59733359c0c2c7f212fd))
* **discord:** waitReady no revienta si disconnect corre antes del timeout ([fb217d0](https://github.com/mikelgmh/BunDeck/commit/fb217d0e77f54d8bad23ba9bcac94f71a8b9036e))


### Features

* **discord:** RPC por pipe IPC como transporte primario ([da2a6dc](https://github.com/mikelgmh/BunDeck/commit/da2a6dc244a34ad2cdcd38574c348ba26a1f4256))
* **discord:** UX simple con spinner y desconectar ([9dfcdc2](https://github.com/mikelgmh/BunDeck/commit/9dfcdc2d1dd966f96870cf9f0480e82a9bb4e775))

# [1.15.0](https://github.com/mikelgmh/BunDeck/compare/v1.14.0...v1.15.0) (2026-11-25)


### Features

* **discord,remote,hw,kiosco:** Discord RPC zero-config, relay URL configurable, asignacion HW al arranque, dialog P2P en kiosco ([32c142c](https://github.com/mikelgmh/BunDeck/commit/32c142c22a8c292e5dd4ee5bf8d086b1a65a1c78))
* **discord:** app real zero-config y callback https en relay ([fcd7fff](https://github.com/mikelgmh/BunDeck/commit/fcd7ffffcb0856659023a178e3e9a003c45c520c))

# [1.14.0](https://github.com/mikelgmh/BunDeck/compare/v1.13.1...v1.14.0) (2026-11-25)


### Bug Fixes

* **kiosco:** banner y modal sin solapes en movil + modal siempre visible ([5f921e5](https://github.com/mikelgmh/BunDeck/commit/5f921e58f5a337e8b6b328bf4c0ed0fae5beff69))
* **profiles:** al cambiar de perfil cada dispositivo va a su pagina asignada ([52da0fc](https://github.com/mikelgmh/BunDeck/commit/52da0fc8959014f4eae7f58d10a274426c3675dd))
* **relay:** la pagina de sesion no valida enlaza al escaner de QR ([f7a5c4e](https://github.com/mikelgmh/BunDeck/commit/f7a5c4ee50d10e2f855c22d9dc534997ec3cb2b7))
* **remote:** modal aprobacion compacta + nombre en QR + pendiente se limpia ([4852ea6](https://github.com/mikelgmh/BunDeck/commit/4852ea6c642aee44c8674b8c296a9413fc0b2b01))
* **remote:** regenerar el QR tras denegar (y tras aprobar en QR) ([abca88a](https://github.com/mikelgmh/BunDeck/commit/abca88ac202bcda368b31724f4382d9226c4896e))
* **remote:** spinner P2P en vista de aprobado + dialogo sin hueco ([84386b8](https://github.com/mikelgmh/BunDeck/commit/84386b8ef1c13b7b3de2fbb2402d2fb53bc7b852))
* **security:** revocar corta de verdad la sesion remota ([d5df93b](https://github.com/mikelgmh/BunDeck/commit/d5df93b4c502c0fdeb38150c476a9ef9b27a1c8e))
* **tests:** aislar BUNDECK_DATA_DIR por fichero para CI determinista ([a15711b](https://github.com/mikelgmh/BunDeck/commit/a15711b7ce59d268fe297929569784a96544d776))
* **tests:** el test de window-action minimize ya no minimiza de verdad ([c35ced8](https://github.com/mikelgmh/BunDeck/commit/c35ced86e4c94e91fef1321cff43835f69d18db9))


### Features

* **logs:** registros por pulsacion (boton, accion, dispositivo) + higiene e2e ([16ee192](https://github.com/mikelgmh/BunDeck/commit/16ee192fa614cfc7ac4ac195f38b9de1ae0979bb))
* **remote:** nombre del dispositivo al aprobar (sugerido iPad Safari, editable) ([26b8701](https://github.com/mikelgmh/BunDeck/commit/26b8701b79f95a26817b217d639149169d33edd3))
* **remote:** renombrar dispositivo desde sesiones + revoke limpia la lista ([e39abc7](https://github.com/mikelgmh/BunDeck/commit/e39abc74f5134e4c05d9e4eeb11c9a9e3ce0be08))
* **remote:** sesiones perennes (sin caducidad) por defecto ([7583704](https://github.com/mikelgmh/BunDeck/commit/7583704bfe5caec24ebb499784e97d3e525f7d1d))
* **spotify:** login bajo demanda desde cualquier dispositivo + quitar Electrobun muerto ([322d46d](https://github.com/mikelgmh/BunDeck/commit/322d46d5617ae23cfd5f8a147cc7f85acd87a694))
* **ui:** modal de conexion en tunel + dot de transporte en kiosco ([0d5c81f](https://github.com/mikelgmh/BunDeck/commit/0d5c81fc5f3e2c5e051f23b2358c2d6c58b80923))
* **ui:** tabs de modo como select en movil (<=700px) ([2b8fb3c](https://github.com/mikelgmh/BunDeck/commit/2b8fb3ce9a2e58ff953d0395d9e7bbf6d6aa34e1))

## [1.13.1](https://github.com/mikelgmh/BunDeck/compare/v1.13.0...v1.13.1) (2026-11-25)


### Bug Fixes

* **relay:** pagina amable en /ui/ con codigo desconocido + e2e enlazar-dispositivo ([ed5b5bb](https://github.com/mikelgmh/BunDeck/commit/ed5b5bbb8e4a330f1fd19628006b0f2c2dfd7592))

# [1.13.0](https://github.com/mikelgmh/BunDeck/compare/v1.12.1...v1.13.0) (2026-11-25)


### Features

* devices, autostart, shortcuts, display e2e y pulido web ([96b8c3c](https://github.com/mikelgmh/BunDeck/commit/96b8c3cfe66ce778036fdf5b1417dc494d5ca75f))

## [1.12.1](https://github.com/mikelgmh/BunDeck/compare/v1.12.0...v1.12.1) (2026-11-25)


### Bug Fixes

* **cli:** bundeck-first daemon exe matching with libredeck fallback ([6a4716e](https://github.com/mikelgmh/BunDeck/commit/6a4716e2ba564983bc60c194ece557f640487783))
* **cli:** manifest URL and process names to bundeck, keep legacy fallbacks ([10a18c9](https://github.com/mikelgmh/BunDeck/commit/10a18c9b998eee49554149b197e2944a860a5268))

# [1.12.0](https://github.com/mikelgmh/BunDeck/compare/v1.11.1...v1.12.0) (2026-11-25)


### Features

* rename BunDeck canonico en binarios, envs y docs + trust bundle ([cca3be2](https://github.com/mikelgmh/BunDeck/commit/cca3be29d370682078e43bc75adba3ca0f98b3a3))

## [1.11.1](https://github.com/mikelgmh/BunDeck/compare/v1.11.0...v1.11.1) (2026-11-24)


### Bug Fixes

* **ci:** restore libredeck binary names in build jobs until rename lands whole ([bd97a9d](https://github.com/mikelgmh/BunDeck/commit/bd97a9d62ae5c91050a50327ae311278297cd820))

# [1.11.0](https://github.com/mikelgmh/BunDeck/compare/v1.10.6...v1.11.0) (2026-11-24)


### Bug Fixes

* **ci:** build web + system fonts in test job; installer tracks libredeck binaries ([b66209a](https://github.com/mikelgmh/BunDeck/commit/b66209a775ce4dab24e3f9e6735f0084bf9a64a8))
* **ci:** bump napi-rs canvas 1.0.9 to 1.2.0 for Linux font discovery ([8c1a5c6](https://github.com/mikelgmh/BunDeck/commit/8c1a5c627a37b1a762ea7ad093f217d49b9ce8b0))
* **devices:** asignacion de pantalla con cambio instantaneo por WS ([11b8aa8](https://github.com/mikelgmh/BunDeck/commit/11b8aa83bb1a908e157df55bd10f97d9d13ab3ec))
* **devices:** el desplegable vuelve a listar solo online ([dc23dfc](https://github.com/mikelgmh/BunDeck/commit/dc23dfc6a09a98bab5d5297b146dd87aa1c5b21c))
* **devices:** el HW sigue la asignacion explicita aunque su sesion este en otro perfil ([2b22ee1](https://github.com/mikelgmh/BunDeck/commit/2b22ee1689eee3116cca3df5aa264d9f07a59cdb))
* **hw:** navigatePageTo dirigido al HW fija su sesion (cubre MCP/flujos) ([906138d](https://github.com/mikelgmh/BunDeck/commit/906138d6ddae55f940f38af787d0931c9095c9cc))
* **kiosk:** click/doble/triple/hold funcionan tambien en kiosco tactil ([6423994](https://github.com/mikelgmh/BunDeck/commit/6423994b393fead605d66299a50e3fe56dcc2a27))
* **relay): rate-limit diferenciado por token + trust proxy + retry-after; feat(webrtc:** DataChannel P2P daemon-frontend con fallback relay ([10c90db](https://github.com/mikelgmh/BunDeck/commit/10c90dbe776f23cd047787dbc5950804e8a811cd))
* **relay:** auto-ir navegaba a /%5Ehttps:/ por regex con barras escapadas en el template ([2dda60a](https://github.com/mikelgmh/BunDeck/commit/2dda60acb925d53042c933e6bcaa1db7f6c61021))
* **relay:** escaner QR de la landing con fallback auto-hospedado (jsqr) para navegadores sin BarcodeDetector (Safari/iPad) ([a15ac80](https://github.com/mikelgmh/BunDeck/commit/a15ac804651a9369206f1850d9a6e96f854fbc9b))
* **remote:** auto-ir tras escanear QR de acceso; timeouts adaptativos en tunel; reintento de hello y aviso de ws-msg huerfano ([cbdf872](https://github.com/mikelgmh/BunDeck/commit/cbdf872813c792792ae67086496607f56cc99aea))
* **remote:** el tunel vuelve a servir el build (el proxy a Astro dev rompia el JS); auto-rebuild en DEV si src es mas nuevo ([ca81ce8](https://github.com/mikelgmh/BunDeck/commit/ca81ce866922ca7bc15179155bd343affb760bcc))
* **remote:** las sesiones del tunel sobreviven a reinicios del daemon y del relay ([3c26998](https://github.com/mikelgmh/BunDeck/commit/3c26998c6521e8412e92857f586f8e5a381f975c))
* **remote:** URL visible en pestana internet del QR; UI viva de Astro por el tunel en DEV y no-store en HTML (iOS) ([cc688e4](https://github.com/mikelgmh/BunDeck/commit/cc688e4286c4e55d115bb64c875ba79cac0f5a24))
* **remote:** web/dist va antes que la copia vieja daemon/web-dist en DEV (y corrige niveles http/) ([01379b9](https://github.com/mikelgmh/BunDeck/commit/01379b9b782caa1f1161f4df542b840c04a44a15))
* **site:** align hero copy with page content on desktop ([c43f782](https://github.com/mikelgmh/BunDeck/commit/c43f782fd5448c4fc5e31e31516a44fddae631fa))
* **site:** mobile hero buttons inline, hide mascot, icon-only github nav, bento features grid ([7bff24b](https://github.com/mikelgmh/BunDeck/commit/7bff24bf38c238354931f5ec5466d09bfa309d4b))
* **site:** restore home workflow section to original design ([78b84fc](https://github.com/mikelgmh/BunDeck/commit/78b84fc0dda972391ce743031db64327b07d7084))
* **ui:** los chips de pagina muestran un solo icono de dispositivo ([7cbd623](https://github.com/mikelgmh/BunDeck/commit/7cbd6235ef8f79025563d62dde11f5553eea3d7a))
* **web:** kiosco encaja el grid a lo ancho y alto sin deformar ([f313fc7](https://github.com/mikelgmh/BunDeck/commit/f313fc73dc7c408fe6f9cc74b42459d0f1f10470))


### Features

* **elgato:** shim en-Worker sin emulacion (sdk + raw) y matriz de 20 plugins ([b3005c5](https://github.com/mikelgmh/BunDeck/commit/b3005c5ca015a4fd65ce7b92257aaafcef47a980))
* gestion de dispositivos en Acceso remoto, nombres por navegador y popover solo en linea ([3c4e49c](https://github.com/mikelgmh/BunDeck/commit/3c4e49c23f8d30fb5a051cbb5ddd2deaf067998c))
* mejoras de dispositivos, pintado de teclas y compatibilidad ([6d33406](https://github.com/mikelgmh/BunDeck/commit/6d33406a6310d8041cf2ca2f158beb5936918ec7))
* press FX + acciones por pulsacion, kiosco, QR relay, LAN por invitacion, grid por pagina ([6fc9043](https://github.com/mikelgmh/BunDeck/commit/6fc904326fcb1d11b39e2ec6809de05b7929e647))
* **remote:** avisar transporte WebRTC vs relay en dialogo de aprobacion y sesiones ([69a28c0](https://github.com/mikelgmh/BunDeck/commit/69a28c0dc61410b6ed62aa0c7a7e71a074db6910))
* **remote:** transporte P2P/Relay visible en sala de espera, banner de sesion y dialogo de aprobacion ([3f9cb04](https://github.com/mikelgmh/BunDeck/commit/3f9cb041cbad7d01403545a20fa06c97ac15b489))
* **streamdeck:** importacion de perfiles (detect, import, bienvenida y ajustes) ([5ef0666](https://github.com/mikelgmh/BunDeck/commit/5ef066624d143714e9155ac0907608d2fe2c41cb))
* **web:** exportar e importar perfil desde el menu del tab ([02230c9](https://github.com/mikelgmh/BunDeck/commit/02230c93d04fa04742ec6d67e5669b91b4a3133f))

## [1.10.6](https://github.com/mikelgmh/BunDeck/compare/v1.10.5...v1.10.6) (2026-11-23)


### Bug Fixes

* **qa-2:** snapshot de Deshacer desde la API + e2e de reglas load ([79892be](https://github.com/mikelgmh/BunDeck/commit/79892bed5f9947c620ac806d7d4a949483ca373e))

## [1.10.5](https://github.com/mikelgmh/BunDeck/compare/v1.10.4...v1.10.5) (2026-11-23)


### Bug Fixes

* **qa:** tormenta assignments, undo sin botones, duplicado forward, race resize, rename ES, icono autosave, resize acotado, búsqueda unificada ([11a6520](https://github.com/mikelgmh/BunDeck/commit/11a6520f4b002f8534beef21ddece9627d88a4bb))

## [1.10.4](https://github.com/mikelgmh/BunDeck/compare/v1.10.3...v1.10.4) (2026-11-23)


### Bug Fixes

* **free-mode:** toggle estable, filas acotadas, icono por defecto y e2e herméticos ([7329049](https://github.com/mikelgmh/BunDeck/commit/7329049f8c199381b29d0a14efd0d8d01a7549bc))

## [1.10.3](https://github.com/mikelgmh/BunDeck/compare/v1.10.2...v1.10.3) (2026-11-23)


### Bug Fixes

* **perf:** carga inicial en paralelo, plugins nativos completos y resync diferido de botones ([19653fc](https://github.com/mikelgmh/BunDeck/commit/19653fc3f4734ee223ed3b9c671d174a7c062ed9))

## [1.10.2](https://github.com/mikelgmh/BunDeck/compare/v1.10.1...v1.10.2) (2026-11-23)


### Bug Fixes

* **updater:** bake LIBREDECK_VERSION into daemon and CLI binaries ([d9ffabf](https://github.com/mikelgmh/BunDeck/commit/d9ffabfc50ae59534f842b0cb2c5fc3973032e5c))

## [1.10.1](https://github.com/mikelgmh/BunDeck/compare/v1.10.0...v1.10.1) (2026-11-23)


### Bug Fixes

* **daemon:** hide PowerShell/terminal windows and cache system metrics ([8181370](https://github.com/mikelgmh/BunDeck/commit/818137041dc5d71c9d71fb96fa18e71b2cdd7185))

# [1.10.0](https://github.com/mikelgmh/BunDeck/compare/v1.9.0...v1.10.0) (2026-11-23)


### Bug Fixes

* **launcher:** skip automatic updates in dev mode ([28e9cc3](https://github.com/mikelgmh/BunDeck/commit/28e9cc34c2b612c212e3ef3405b6c2863a85ce52))


### Features

* **updater:** download updates automatically ([cab58d7](https://github.com/mikelgmh/BunDeck/commit/cab58d7bee41c0ef9baae7689096a987f495fa44))

# [1.9.0](https://github.com/mikelgmh/BunDeck/compare/v1.8.1...v1.9.0) (2026-11-23)


### Features

* improve action configuration and deck experience ([ee8ed32](https://github.com/mikelgmh/BunDeck/commit/ee8ed32015b45e88cc34138d10063c65c2be607c))

## [1.8.1](https://github.com/mikelgmh/BunDeck/compare/v1.8.0...v1.8.1) (2026-11-23)


### Bug Fixes

* **launcher:** update a TEMP con error accionable sin admin, ventana con scroll 440x860 y aviso sin host Electrobun ([802fd0d](https://github.com/mikelgmh/BunDeck/commit/802fd0d9065ee25fbde8445e626f01e21b48b568))

# [1.8.0](https://github.com/mikelgmh/BunDeck/compare/v1.7.2...v1.8.0) (2026-11-23)


### Features

* add flows, device sessions and mobile deck ([5e8c116](https://github.com/mikelgmh/BunDeck/commit/5e8c11600f54774928d22a79d471805d05232d3e))


### Performance Improvements

* memoiza render de teclas, indexa botones, batch WS, code-splitting y batch backend ([fd984b3](https://github.com/mikelgmh/BunDeck/commit/fd984b3bef524fe2e92d5198a12fe956e461c9a1))

## [1.7.2](https://github.com/mikelgmh/BunDeck/compare/v1.7.1...v1.7.2) (2026-11-22)


### Bug Fixes

* **relay:** rewrite Astro island asset URLs through tunnel so approved phone loads CSS/JS ([da49cbd](https://github.com/mikelgmh/BunDeck/commit/da49cbd7013b74abf5c5a63e2c512e5780a5eecf))
* **web:** init iconImage and content checks so cleared key images don't persist ([ef93458](https://github.com/mikelgmh/BunDeck/commit/ef934582453dfc2b19f1e034da50320c6e1894f0))

## [1.7.1](https://github.com/mikelgmh/BunDeck/compare/v1.7.0...v1.7.1) (2026-11-22)


### Bug Fixes

* prevent launcher stalls and version mismatches ([98b0b94](https://github.com/mikelgmh/BunDeck/commit/98b0b94ca4d4f14eb67f827a49d86b7080647b72))

# [1.7.0](https://github.com/mikelgmh/BunDeck/compare/v1.6.0...v1.7.0) (2026-11-21)


### Bug Fixes

* **ci:** restaurar fetch real en afterEach de system-e2e en vez de undefined ([3e7ad69](https://github.com/mikelgmh/BunDeck/commit/3e7ad69faeff6425ba6bffc1439c8e4f7fac0d9e))
* **relay:** Dockerfile con contexto repo-root para openship ([45cb137](https://github.com/mikelgmh/BunDeck/commit/45cb13768eb7d3b6057393fae074809b09dfbf26))
* **relay:** fallback a almacenamiento efimero si /data no es escribible ([b9e313a](https://github.com/mikelgmh/BunDeck/commit/b9e313a22122008a50a5f5fe0fb0e9a387183cc2))
* **remote:** relay publico por defecto + protocolo E2E unificado ([bb2db46](https://github.com/mikelgmh/BunDeck/commit/bb2db465d6bf39ed758f16920cef48ed73fd9da5))
* **remote:** relay publico por defecto, protocolo E2E unificado y diagnostico de tunel ([57b6c56](https://github.com/mikelgmh/BunDeck/commit/57b6c56505a8c2634ea2fe55553742c4d0df8159))
* **web:** grid centrado en el escenario (min-height en asides, bd-stack con margin auto) ([8ad0946](https://github.com/mikelgmh/BunDeck/commit/8ad0946211556cd5a2e8aab728865489341b572d))


### Features

* catalogo plugins + 25 plugins nuevos + relay E2E + remote pane ([bb3138d](https://github.com/mikelgmh/BunDeck/commit/bb3138d482b6bc8b5c45d5c5156612a8c8a6f97a))
* **relay:** landing publica GET / con guia de conexion (ES/EN) ([b7c95b6](https://github.com/mikelgmh/BunDeck/commit/b7c95b64ce2052e4e2ebaf91620c5836db6de4d8))
* **remote:** emparejamiento por QR - GET /remote/qr, mostrar/escanear con camara, deteccion movil ([c352693](https://github.com/mikelgmh/BunDeck/commit/c352693bb42fd0735f20702f200b4843782c6afc))
* **remote:** UI remota por internet via relay (tunel inverso + aprobacion en host) ([a279d4a](https://github.com/mikelgmh/BunDeck/commit/a279d4ac95ea9fb82d87f5a495c089c9cdda7f16))
* **web:** Entrar desde internet primero, fuera churro de estado, switch DaisyUI ([914711a](https://github.com/mikelgmh/BunDeck/commit/914711acefe7e983cb48a0dce690a6113c2da5e7))
* **web:** separa Acceso remoto en Enlazar otro BunDeck vs Entrar desde internet ([4612bf9](https://github.com/mikelgmh/BunDeck/commit/4612bf9859204d4a16bb7950c0d0ca8253dfa674))

# [1.6.0](https://github.com/mikelgmh/BunDeck/compare/v1.5.0...v1.6.0) (2026-11-21)


### Bug Fixes

* **ci:** daemon build sin --windows-hide-console fuera de Windows; build:win solo en Windows ([7d0417e](https://github.com/mikelgmh/BunDeck/commit/7d0417e4cac994f3e9fd6f284135bb6155c723b6))
* **ci:** qualify gpui::Window in non-Windows title_chrome stub ([7113a7e](https://github.com/mikelgmh/BunDeck/commit/7113a7ed7147077ee7d75baf61cc230bfdcc4595))
* **ci:** quote step name with colon and install Linux GPUI system deps ([f180ed5](https://github.com/mikelgmh/BunDeck/commit/f180ed5847b5e3e1c9f57b1043b165cdee23bc03))
* **ci:** shell bash en pasos con sintaxis bash para que el build de Windows no use pwsh ([d5af546](https://github.com/mikelgmh/BunDeck/commit/d5af54643e097397582b689b339ca476ca6b7547))
* **ci:** vendor xattr 0.2.3 with Linux ENOATTR fix ([41e3d0a](https://github.com/mikelgmh/BunDeck/commit/41e3d0a7217f58d0da6d660676f5fb4d1f6ec68f))


### Features

* managed auto-update with signed bundles, wider sidebar ([70ab955](https://github.com/mikelgmh/BunDeck/commit/70ab955e4fea57aeaefc6628a5f6d46909a8cd2f))

# [1.5.0](https://github.com/mikelgmh/BunDeck/compare/v1.4.0...v1.5.0) (2026-11-21)


### Bug Fixes

* **ci:** instalar dependencias raiz en el job test ([9656834](https://github.com/mikelgmh/BunDeck/commit/9656834bb145a8d64a1359675e22fd14efb722d1))
* **ci:** version.iss en vez de /DAppVersion para ISCC ([5c391f8](https://github.com/mikelgmh/BunDeck/commit/5c391f82cce51a01d41da6a63888fb67ef65312d))
* **ci:** web/.npmrc con legacy-peer-deps para que npm ci pase ([140548c](https://github.com/mikelgmh/BunDeck/commit/140548c74654d8b506852bf7a7d34e0c47c00928))
* **test:** esperar setGlobalSettings en elgato-host antes de afirmar ([c1a7e37](https://github.com/mikelgmh/BunDeck/commit/c1a7e37f9d60548b1681cc7bc0aa43009f08ab39))


### Features

* Add streamdeck connection ([bac06bf](https://github.com/mikelgmh/BunDeck/commit/bac06bfaeb8b73ecbc81007bd33a7e1c6288f504))
* Default profile in prod ([cea9d12](https://github.com/mikelgmh/BunDeck/commit/cea9d12e45736fff6b532e17f969e6db6edc3ee2))
* plugins OBS/Spotify/Elgato, launcher GPUI, host Electrobun y fixes de CI e instalador ([3d73931](https://github.com/mikelgmh/BunDeck/commit/3d7393138b2e3933e990fc41dbcaa0634b132c9d))

# [1.5.0](https://github.com/mikelgmh/BunDeck/compare/v1.4.0...v1.5.0) (2026-11-21)


### Bug Fixes

* **ci:** instalar dependencias raiz en el job test ([9656834](https://github.com/mikelgmh/BunDeck/commit/9656834bb145a8d64a1359675e22fd14efb722d1))
* **ci:** version.iss en vez de /DAppVersion para ISCC ([5c391f8](https://github.com/mikelgmh/BunDeck/commit/5c391f82cce51a01d41da6a63888fb67ef65312d))
* **ci:** web/.npmrc con legacy-peer-deps para que npm ci pase ([140548c](https://github.com/mikelgmh/BunDeck/commit/140548c74654d8b506852bf7a7d34e0c47c00928))
* **test:** esperar setGlobalSettings en elgato-host antes de afirmar ([c1a7e37](https://github.com/mikelgmh/BunDeck/commit/c1a7e37f9d60548b1681cc7bc0aa43009f08ab39))


### Features

* Add streamdeck connection ([bac06bf](https://github.com/mikelgmh/BunDeck/commit/bac06bfaeb8b73ecbc81007bd33a7e1c6288f504))
* Default profile in prod ([cea9d12](https://github.com/mikelgmh/BunDeck/commit/cea9d12e45736fff6b532e17f969e6db6edc3ee2))
* plugins OBS/Spotify/Elgato, launcher GPUI, host Electrobun y fixes de CI e instalador ([3d73931](https://github.com/mikelgmh/BunDeck/commit/3d7393138b2e3933e990fc41dbcaa0634b132c9d))

# [1.5.0](https://github.com/mikelgmh/BunDeck/compare/v1.4.0...v1.5.0) (2025-12-01)


### Features

* Add streamdeck connection ([bac06bf](https://github.com/mikelgmh/BunDeck/commit/bac06bfaeb8b73ecbc81007bd33a7e1c6288f504))
* Default profile in prod ([cea9d12](https://github.com/mikelgmh/BunDeck/commit/cea9d12e45736fff6b532e17f969e6db6edc3ee2))

# [1.5.0](https://github.com/mikelgmh/BunDeck/compare/v1.4.0...v1.5.0) (2025-11-25)


### Features

* Add streamdeck connection ([bac06bf](https://github.com/mikelgmh/BunDeck/commit/bac06bfaeb8b73ecbc81007bd33a7e1c6288f504))
* Default profile in prod ([cea9d12](https://github.com/mikelgmh/BunDeck/commit/cea9d12e45736fff6b532e17f969e6db6edc3ee2))

# [1.5.0](https://github.com/mikelgmh/BunDeck/compare/v1.4.0...v1.5.0) (2025-11-25)


### Features

* Default profile in prod ([cea9d12](https://github.com/mikelgmh/BunDeck/commit/cea9d12e45736fff6b532e17f969e6db6edc3ee2))

# [1.4.0](https://github.com/mikelgmh/BunDeck/compare/v1.3.2...v1.4.0) (2025-11-25)


### Features

* auto update change ([5108e8a](https://github.com/mikelgmh/BunDeck/commit/5108e8a729514d14c45cccaaf560845c8b3aa111))

## [1.3.2](https://github.com/mikelgmh/BunDeck/compare/v1.3.1...v1.3.2) (2025-11-21)


### Bug Fixes

* Semantic release fix ([89da449](https://github.com/mikelgmh/BunDeck/commit/89da44972c121afaa765c0e06e2c3bcaf4167e0c))

## [1.3.1](https://github.com/mikelgmh/BunDeck/compare/v1.3.0...v1.3.1) (2025-11-21)


### Bug Fixes

* Fix auto update feature ([0e6d4b6](https://github.com/mikelgmh/BunDeck/commit/0e6d4b64c3785611daa9171d3bd7b226f47945ee))

# [1.3.0](https://github.com/mikelgmh/BunDeck/compare/v1.2.0...v1.3.0) (2025-11-21)


### Features

* Fix pipeline ([e00479a](https://github.com/mikelgmh/BunDeck/commit/e00479af2ce804cfacf28d866b10497db7d134a0))
* Inno setup ([020fe1e](https://github.com/mikelgmh/BunDeck/commit/020fe1e235c9fcba5080a0215642de2d17064c5f))

# [1.2.0](https://github.com/mikelgmh/BunDeck/compare/v1.1.0...v1.2.0) (2025-11-21)


### Bug Fixes

* **daemon:** fix web-dist file serving in compiled executable ([a4f5702](https://github.com/mikelgmh/BunDeck/commit/a4f570214eb41074f6f2d3af4dc5bd8ee64704ca))


### Features

* New release ([0b40831](https://github.com/mikelgmh/BunDeck/commit/0b40831d1cbe6962872031dfc8f8a7a3735207dd))

# [1.1.0](https://github.com/mikelgmh/BunDeck/compare/v1.0.0...v1.1.0) (2025-11-19)


### Bug Fixes

* **ci:** create dedicated script for cross-platform file operations ([e717c00](https://github.com/mikelgmh/BunDeck/commit/e717c00ed7d963be389591794c0887bebdb2bd7a))
* **ci:** fix mkdir command compatibility in Windows GitHub Actions ([1db10c5](https://github.com/mikelgmh/BunDeck/commit/1db10c5effa9eead982bd9400ca4a0011b372f14))
* **ci:** use cross-platform commands for directory operations ([2a75cd6](https://github.com/mikelgmh/BunDeck/commit/2a75cd6ef2e5fcd32503551b67409369c482fac7))
* **daemon:** make systray module optional for cross-platform compatibility ([ed40e29](https://github.com/mikelgmh/BunDeck/commit/ed40e29896e0385c33ae26613f882f076c16dc70))
* move deprecated Dashboard.vue to avoid build errors ([67bd601](https://github.com/mikelgmh/BunDeck/commit/67bd6011b4ddc0b9f30f0f6947314d4ac7f86339))


### Features

* Build and auto update ([2f2023e](https://github.com/mikelgmh/BunDeck/commit/2f2023ef68e9412574053975066e752cc169995e))
* unify daemon and web bundles with Bun, add lightweight tray icon ([8ae2d18](https://github.com/mikelgmh/BunDeck/commit/8ae2d18b428e0192d1bb2271e9e06734dfb2d2ef))

# 1.0.0 (2025-11-19)


### Bug Fixes

* add contents write permission to release job for semantic-release ([05bd53a](https://github.com/mikelgmh/BunDeck/commit/05bd53aed38d618124215ce11bacae60c8318830))
* Fix package.json ([9880107](https://github.com/mikelgmh/BunDeck/commit/98801070c6a8e9564ecf829266a3c97d386a15d3))
* update Node.js version to 22 for semantic-release compatibility ([a51ecdd](https://github.com/mikelgmh/BunDeck/commit/a51ecddaea4c1152109e774eb89cf1a73f8a3e19))
* use bun install for web dependencies in CI to avoid rollup binary issues ([8a2fb9a](https://github.com/mikelgmh/BunDeck/commit/8a2fb9a29d6485c6e75bce5911461f208da5e7b1))
* use bun instead of npm in GitHub Actions workflow ([7ef91f6](https://github.com/mikelgmh/BunDeck/commit/7ef91f6e1dc5e5c050a6625a78410f4ac2606165))


### Features

* add comprehensive CI/CD pipeline with tests and badges ([6587eb4](https://github.com/mikelgmh/BunDeck/commit/6587eb468d6e146d978f6ab814d425dac33d6eef))
* CI and semantic release ([6705955](https://github.com/mikelgmh/BunDeck/commit/6705955d6680922a226a00da84fdf656eae242ca))
* setup automated releases with semantic-release ([246c9cb](https://github.com/mikelgmh/BunDeck/commit/246c9cb56d567463924301b80c46419de15eddc5))
