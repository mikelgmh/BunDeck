#if FileExists("version.iss")
  ; Generado por build.sh / CI desde package.json (no commitear).
  #include "version.iss"
#else
  ; Fallback manual para `iscc installer.iss` directo. Mantener sincronizado.
  #define AppVersion "1.5.0"
#endif
[Setup]
AppName=BunDeck
; Identificador estable para que futuras actualizaciones por usuario
; actualicen esta instalación en su sitio.
AppId=BunDeck
AppVersion={#AppVersion}
AppPublisher=Mikel
AppPublisherURL=https://github.com/mikelgmh/BunDeck
AppSupportURL=https://github.com/mikelgmh/BunDeck
AppUpdatesURL=https://github.com/mikelgmh/BunDeck
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\bundeck-launcher.exe
DefaultDirName={localappdata}\Programs\BunDeck
DisableDirPage=yes
UsePreviousAppDir=no
PrivilegesRequired=lowest
DefaultGroupName=BunDeck
AllowNoIcons=yes
OutputDir=installer
OutputBaseFilename=BunDeck-Setup
Compression=lzma
SolidCompression=yes
WizardStyle=modern
; Mutex de instancia única del launcher (ver launcher/src/instance.rs:
; Local\BunDeck.Launcher.SingleInstance). Si el launcher sigue en marcha,
; el instalador avisa en vez de dejar un zombie ocupando 3001/3002/3003.
AppMutex=BunDeck.Launcher.SingleInstance
CloseApplications=yes
CloseApplicationsFilter=*.exe
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
; restartreplace: si un exe está bloqueado (zombie 1.30 ocupando puertos), no
; se omite en silencio dejando el exe viejo (ese era el "1.33 muestra 1.30");
; se reemplaza al reiniciar. Mantiene ignoreversion (el versionado lo lleva
; active.json, no el recurso del exe).
Source: "dist\bundeck-daemon.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-cli.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-launcher.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-updater.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-spotify-auth.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete skipifsourcedoesntexist
Source: "dist\active.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "icon.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "dist\web-dist\*"; DestDir: "{app}\web-dist"; Flags: ignoreversion recursesubdirs createallsubdirs
; Runtime HID nativo (node-hid + prebuilds + JS Elgato con requires
; relativizados; ver daemon/scripts/collect-hid.mjs). Sin esto, el binario
; --compile no carga el binding y la StreamDeck no sale en la lista.
; skipifsourcedoesntexist: builds manuales antiguos sin hid/ siguen instalando.
Source: "dist\hid\*"; DestDir: "{app}\hid"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist

[Dirs]
; Data-dir canónica %APPDATA%\BunDeck\data (ver daemon/src/config.ts).
; Nunca se borra al desinstalar (uninsneveruninstall): la desinstalación
; conserva perfiles, botones y plugins. Migración pre-rebrand: si existe
; %APPDATA%\LibreDeck\data\db.sqlite y aún no hay DB en BunDeck, el daemon
; y el launcher la reutilizan (ver resolveDataDir/user_data_dir) en vez de
; arrancar con una DB vacía silenciosa.
Name: "{%APPDATA}\BunDeck"; Flags: uninsneveruninstall
Name: "{%APPDATA}\BunDeck\data"; Flags: uninsneveruninstall
Name: "{%APPDATA}\BunDeck\data\assets"; Flags: uninsneveruninstall
Name: "{%APPDATA}\BunDeck\data\logs"; Flags: uninsneveruninstall
Name: "{%APPDATA}\BunDeck\data\plugins"; Flags: uninsneveruninstall

[Icons]
Name: "{group}\BunDeck"; Filename: "{app}\bundeck-launcher.exe"; IconFilename: "{app}\icon.ico"
Name: "{group}\{cm:UninstallProgram,BunDeck}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\BunDeck"; Filename: "{app}\bundeck-launcher.exe"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\bundeck-launcher.exe"; Description: "{cm:LaunchProgram,BunDeck}"; Flags: nowait postinstall skipifsilent

[Code]
// Anti-zombie: un daemon/launcher viejo ocupando 3001/3002/3003 deja la app
// nueva en "navegador abierto pero desconectado". Antes de instalar o
// desinstalar se pide el apagado limpio (POST /api/v1/admin/shutdown) y, si
// sigue vivo, se mata el proceso. Best-effort: nunca bloquea el setup.
function StopBunDeckStack(): Boolean;
var
  ResultCode: Integer;
begin
  Result := True;
  // Apagado limpio del daemon (responde al instante, muere en ~2s).
  try
    Exec('powershell.exe',
      '-NoProfile -NonInteractive -Command "try { Invoke-RestMethod -Uri http://127.0.0.1:3001/api/v1/admin/shutdown -Method Post -TimeoutSec 3 | Out-Null } catch { }"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  except
  end;
  Sleep(2500);
  // Si sigue vivo, kill por imagen (cubre daemon/launcher/updater viejos).
  Exec('taskkill.exe', '/F /IM bundeck-daemon.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM bundeck-launcher.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM bundeck-updater.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM bundeck-spotify-auth.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  // Nombres pre-rebrand, por si quedó algo antiguo ocupando los puertos.
  Exec('taskkill.exe', '/F /IM libredeck-daemon.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM libredeck-launcher.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function InitializeSetup(): Boolean;
begin
  StopBunDeckStack();
  Result := True;
end;

function InitializeUninstall(): Boolean;
begin
  StopBunDeckStack();
  Result := True;
end;
