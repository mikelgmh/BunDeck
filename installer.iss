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
; Instalación fresca VERSIONADA (anti "versión fantasma"): los binarios y
; web-dist van a versions\<ver>\ y active.json flipea al final en [Code]
; (tmp + rename atómico). El launcher arranca SIEMPRE versions/<activa>/.
; restartreplace: si un exe está bloqueado (zombie 1.30 ocupando puertos), no
; se omite en silencio dejando el exe viejo (ese era el "1.33 muestra 1.30");
; se reemplaza al reiniciar. Mantiene ignoreversion (el versionado lo lleva
; active.json, no el recurso del exe).
; Payload versionado (lo que sirve el launcher):
Source: "dist\bundeck-daemon.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-cli.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-launcher.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-updater.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-spotify-auth.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete skipifsourcedoesntexist
Source: "dist\bundeck-input.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete skipifsourcedoesntexist
Source: "dist\bundeck-virtual-deck.exe"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion restartreplace uninsrestartdelete skipifsourcedoesntexist
Source: "icon.ico"; DestDir: "{app}\versions\{#AppVersion}"; Flags: ignoreversion
Source: "dist\web-dist\*"; DestDir: "{app}\versions\{#AppVersion}\web-dist"; Flags: ignoreversion recursesubdirs createallsubdirs
; Runtime HID nativo (node-hid + prebuilds + JS Elgato con requires
; relativizados; ver daemon/scripts/collect-hid.mjs). Sin esto, el binario
; --compile no carga el binding y la StreamDeck no sale en la lista.
; skipifsourcedoesntexist: builds manuales antiguos sin hid/ siguen instalando.
Source: "dist\hid\*"; DestDir: "{app}\versions\{#AppVersion}\hid"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist
; Bootstrap en raíz: install_root es el dir del launcher en ejecución.
; El daemon SIEMPRE sale de versions/<activa>/ (ver updater.rs); estas
; copias solo arrancan el launcher tras instalar.
; El daemon estable en raíz es el SHIM ANTI-FIREWALL: misma ruta en cada
; update para que la regla del firewall sobreviva (updater.rs lo sincroniza
; tras cada apply; aquí se deja listo para instalaciones frescas).
Source: "dist\bundeck-daemon.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-launcher.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "dist\bundeck-updater.exe"; DestDir: "{app}"; Flags: ignoreversion restartreplace uninsrestartdelete
Source: "icon.ico"; DestDir: "{app}"; Flags: ignoreversion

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
  Exec('taskkill.exe', '/F /IM bundeck-input.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM bundeck-virtual-deck.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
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

// Extrae el primer token X.Y.Z de la salida de `--version`.
function ExtractVersion(const Output: AnsiString): String;
var
  i, Start: Integer;
begin
  Result := '';
  i := 1;
  while i <= Length(Output) do
  begin
    if (Output[i] >= '0') and (Output[i] <= '9') then
    begin
      Start := i;
      while (i <= Length(Output)) and (((Output[i] >= '0') and (Output[i] <= '9')) or (Output[i] = '.')) do
        Inc(i);
      Result := Copy(Output, Start, i - Start);
      while (Length(Result) > 0) and (Result[Length(Result)] = '.') do
        Delete(Result, Length(Result), 1);
      if Pos('.', Result) > 0 then
        Exit;
      Result := '';
    end
    else
      Inc(i);
  end;
end;

// Ejecuta un exe con `--version` y devuelve su salida (best-effort).
function DaemonVersionOutput(const ExePath: String): AnsiString;
var
  ResultCode: Integer;
  TmpFile: String;
begin
  Result := '';
  TmpFile := ExpandConstant('{tmp}\bundeck-version.txt');
  DeleteFile(TmpFile);
  Exec('cmd.exe',
    ExpandConstant('/c ""') + ExePath + '" --version > "' + TmpFile + '" 2>&1"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if FileExists(TmpFile) then
  begin
    LoadStringFromFile(TmpFile, Result);
    DeleteFile(TmpFile);
  end;
end;

// Migración legacy: si no hay versions/ pero sí exes planos de una
// instalación anterior, se archivan en versions/<vieja>/ ANTES del flip.
// Si la versión no se puede determinar, se dejan: el launcher (al arrancar)
// y el daemon (al resolver) migran solos (ver ensure_versioned_layout,
// migrateLegacyLayout). Nunca falla el setup.
procedure MigrateLegacyFlatInstall();
var
  App, FlatDaemon, Ver, DestDir: String;
begin
  App := ExpandConstant('{app}');
  if DirExists(App + '\versions') then
    Exit;
  FlatDaemon := App + '\bundeck-daemon.exe';
  if not FileExists(FlatDaemon) then
    Exit;
  Ver := ExtractVersion(DaemonVersionOutput(FlatDaemon));
  if Ver = '' then
    Exit;
  DestDir := App + '\versions\' + Ver;
  if not ForceDirectories(DestDir) then
    Exit;
  RenameFile(FlatDaemon, DestDir + '\bundeck-daemon.exe');
  RenameFile(App + '\bundeck-cli.exe', DestDir + '\bundeck-cli.exe');
  RenameFile(App + '\bundeck-updater.exe', DestDir + '\bundeck-updater.exe');
  RenameFile(App + '\bundeck-spotify-auth.exe', DestDir + '\bundeck-spotify-auth.exe');
  RenameFile(App + '\bundeck-input.exe', DestDir + '\bundeck-input.exe');
  RenameFile(App + '\bundeck-virtual-deck.exe', DestDir + '\bundeck-virtual-deck.exe');
end;

// Flip atómico de active.json (tmp + rename, como queueRequest en el daemon
// y write_active en el launcher): el lector nunca ve un active.json a medias.
procedure WriteActiveAtomic(const Version: String);
var
  App, Tmp, Dest, Bak, Content: String;
begin
  App := ExpandConstant('{app}');
  Tmp := App + '\active.json.tmp';
  Dest := App + '\active.json';
  Bak := App + '\active.json.bak';
  Content := '{"version":"' + Version + '"}';
  SaveStringToFile(Tmp, Content, False);
  if FileExists(Dest) then
  begin
    DeleteFile(Bak);
    RenameFile(Dest, Bak);
    DeleteFile(Dest);
  end;
  RenameFile(Tmp, Dest);
end;

// Sincroniza el shim estable anti-firewall `{app}\bundeck-daemon.exe`
// desde `versions\<ver>\`. Misma ruta en cada update → la regla del
// firewall (perfil privado, 3001-3003) sobrevive y Windows no vuelve a
// preguntar. Best-effort: si el exe está bloqueado, restartreplace lo hará
// al reiniciar.
procedure SyncStableDaemon();
var
  Src, Dst: String;
begin
  Src := ExpandConstant('{app}\versions\{#AppVersion}\bundeck-daemon.exe');
  Dst := ExpandConstant('{app}\bundeck-daemon.exe');
  if FileExists(Src) then
  begin
    try
      FileCopy(Src, Dst, False);
    except
    end;
  end;
end;

// Intenta crear la regla estable del firewall (perfil privado, TCP
// 3001-3003 sobre el shim estable). Best-effort: con
// PrivilegesRequired=lowest no hay admin y netsh falla en silencio; la regla
// definitiva se crea al activar "Red local" (helper elevado) o a mano una
// sola vez — a partir de ahí sobrevive a los updates por el shim estable.
procedure EnsureFirewallRule();
var
  ResultCode: Integer;
  Prog, RuleName: String;
begin
  Prog := ExpandConstant('{app}\bundeck-daemon.exe');
  RuleName := 'BunDeck Daemon';
  if not FileExists(Prog) then
    Exit;
  try
    Exec('netsh.exe',
      'advfirewall firewall delete rule name="' + RuleName + '"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  except
  end;
  try
    Exec('netsh.exe',
      'advfirewall firewall add rule name="' + RuleName + '" dir=in action=allow program="' + Prog + '" protocol=TCP localport=3001-3003 profile=private',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  except
  end;
end;

// Verificación post-instalación (fail-loud): el daemon versionado debe
// reportar EXACTAMENTE la versión instalada (`--version` horneado vía
// --define). Si no coincide, se avisa en vez de declarar éxito silencioso.
function VerifyInstalledVersion(): Boolean;
var
  VersionOut: AnsiString;
begin
  VersionOut := DaemonVersionOutput(ExpandConstant('{app}\versions\{#AppVersion}\bundeck-daemon.exe'));
  Result := Pos('{#AppVersion}', VersionOut) > 0;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Msg: String;
begin
  if CurStep = ssPostInstall then
  begin
    MigrateLegacyFlatInstall();
    WriteActiveAtomic('{#AppVersion}');
    SyncStableDaemon();
    EnsureFirewallRule();
    if not VerifyInstalledVersion() then
    begin
      Msg := 'BunDeck {#AppVersion} se instaló pero el daemon no reporta esa versión.' + #13#10 +
        'No abras el panel contra una API vieja: reinstala o revisa launcher-update.log ' +
        'en %APPDATA%\BunDeck\data.';
      MsgBox(Msg, mbError, MB_OK);
    end;
  end;
end;
