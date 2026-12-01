; ShobAI Code Windows installer (Inno Setup 6). Build it with shobai/installer/build.ps1, which passes:
;   /DAppVersion=0.1.0  /DSourceDir=<folder with shobai.exe>  /DRepoRoot=<fork root>  /DOutputDir=<folder>
; Installs shobai.exe to Program Files (all users) or %LOCALAPPDATA%\Programs (just me), adds its folder to PATH,
; and registers an uninstaller that removes it from PATH again.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6C1F3E4B-7E1A-4E1E-9C1B-5A0B6C0D5E21}
AppName=ShobAI Code
AppVersion={#AppVersion}
AppVerName=ShobAI Code {#AppVersion}
AppPublisher=ShobAI
AppPublisherURL=https://shobai.app
AppSupportURL=https://shobai.app/code
DefaultDirName={autopf}\ShobAI Code
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
ChangesEnvironment=yes
OutputDir={#OutputDir}
OutputBaseFilename=shobai-code-setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=ShobAI Code
UninstallDisplayIcon={app}\bin\shobai.exe
LicenseFile={#RepoRoot}\LICENSE
InfoAfterFile={#RepoRoot}\shobai\installer\after-install.txt

[Files]
Source: "{#SourceDir}\shobai.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "{#RepoRoot}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#RepoRoot}\NOTICE"; DestDir: "{app}"; Flags: ignoreversion

[UninstallRun]
; Stop the background server so its executable can be removed.
Filename: "{app}\bin\shobai.exe"; Parameters: "service stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopService"

[Code]
function EnvRoot(): Integer;
begin
  if IsAdminInstallMode then Result := HKEY_LOCAL_MACHINE else Result := HKEY_CURRENT_USER;
end;

function EnvKey(): String;
begin
  if IsAdminInstallMode then
    Result := 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
  else
    Result := 'Environment';
end;

function PathHas(Paths, Dir: String): Boolean;
begin
  Result := Pos(';' + Uppercase(Dir) + ';', ';' + Uppercase(Paths) + ';') > 0;
end;

procedure AddToPath(Dir: String);
var
  Paths: String;
begin
  if not RegQueryStringValue(EnvRoot(), EnvKey(), 'Path', Paths) then Paths := '';
  if PathHas(Paths, Dir) then exit;
  if (Paths <> '') and (Copy(Paths, Length(Paths), 1) <> ';') then Paths := Paths + ';';
  RegWriteExpandStringValue(EnvRoot(), EnvKey(), 'Path', Paths + Dir);
end;

procedure RemoveFromPath(Dir: String);
var
  Paths: String;
  P: Integer;
begin
  if not RegQueryStringValue(EnvRoot(), EnvKey(), 'Path', Paths) then exit;
  Paths := ';' + Paths + ';';
  P := Pos(';' + Uppercase(Dir) + ';', Uppercase(Paths));
  if P = 0 then exit;
  Delete(Paths, P, Length(Dir) + 1);
  Paths := Copy(Paths, 2, Length(Paths) - 2);
  RegWriteExpandStringValue(EnvRoot(), EnvKey(), 'Path', Paths);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  // An upgrade over a running background server would fail to replace shobai.exe.
  if FileExists(ExpandConstant('{app}\bin\shobai.exe')) then
    Exec(ExpandConstant('{app}\bin\shobai.exe'), 'service stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then AddToPath(ExpandConstant('{app}\bin'));
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then RemoveFromPath(ExpandConstant('{app}\bin'));
end;
