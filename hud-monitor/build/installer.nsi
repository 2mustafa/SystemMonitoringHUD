; HUD Monitor installer (NSIS 3, Unicode)
; makensis -DAPPDIR=<packaged app dir> -DVERSION=x.y.z -DOUTFILE=<setup.exe> installer.nsi

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
RequestExecutionLevel admin

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!define APPNAME "HUD Monitor"
!define EXENAME "HUD Monitor.exe"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define RUNVALUE "local.hud-monitor"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HUDMonitor"

Name "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\${APPNAME}"
InstallDirRegKey HKLM "${UNINSTKEY}" "InstallLocation"
BrandingText "${APPNAME} ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "HUD Monitor"

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!define MUI_ICON "..\assets\icon.ico"
!define MUI_UNICON "..\assets\icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install ${APPNAME} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Hardware dashboard for desktops and laptops: CPU, GPU, RAM, drives, internet, battery and power cost, system-health warnings, built-in wallpapers and themes. English and Persian.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start ${APPNAME} now"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchAsUser

Var Dialog
Var CbStartup
Var CbSensors
Var CbDesktop
Var DoStartup
Var DoSensors
Var DoDriver
Var CbDriver
Var DoDesktop
Var RbLocation
Var RbDynamic
Var RbManual
Var TxPrice
Var PriceMode
Var PriceValue
Var DlCurrency
Var Currency

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom OptionsPage OptionsLeave
Page custom PricePage PriceLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "${APPNAME} needs 64-bit Windows."
    Abort
  ${EndIf}
  SetRegView 64
  ; defaults (also used for silent installs: Setup.exe /S)
  StrCpy $DoStartup ${BST_CHECKED}
  StrCpy $DoSensors ${BST_CHECKED}
  StrCpy $DoDriver ${BST_UNCHECKED}
  StrCpy $DoDesktop ${BST_CHECKED}
  StrCpy $PriceMode "location"
  StrCpy $PriceValue "0.35"
  StrCpy $Currency "EUR"
FunctionEnd

Function OptionsPage
  !insertmacro MUI_HEADER_TEXT "Options" "Choose how ${APPNAME} is set up."
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}

  ${NSD_CreateCheckbox} 0 0 100% 12u "Start ${APPNAME} when Windows starts (Startup apps)"
  Pop $CbStartup
  ${NSD_SetState} $CbStartup $DoStartup
  ${NSD_CreateLabel} 12u 13u 95% 18u "Recommended: the energy history is most accurate when the app runs from switch-on. You can change this later in the tray menu or in Windows Settings > Apps > Startup."
  Pop $0

  ${NSD_CreateCheckbox} 0 36u 100% 12u "Set up sensors (LibreHardwareMonitor)"
  Pop $CbSensors
  ${NSD_SetState} $CbSensors $DoSensors
  ${NSD_OnClick} $CbSensors SensorsClicked
  ${NSD_CreateLabel} 12u 48u 95% 18u "Installs LibreHardwareMonitor to Program Files (winget, needs internet) for GPU, drive, battery and PSU data. Its web server is limited to this PC and password-protected."
  Pop $0
  ${NSD_CreateCheckbox} 12u 68u 95% 12u "Also install the PawnIO driver (for CPU temperature and voltages)"
  Pop $CbDriver
  ${NSD_SetState} $CbDriver $DoDriver
  ${NSD_CreateLabel} 24u 80u 90% 18u "A signed, open-source kernel driver with full system rights. Removed again on uninstall if you choose."
  Pop $0
  ${If} $DoSensors != ${BST_CHECKED}
    EnableWindow $CbDriver 0
  ${EndIf}

  ${NSD_CreateCheckbox} 0 104u 100% 12u "Create a desktop shortcut"
  Pop $CbDesktop
  ${NSD_SetState} $CbDesktop $DoDesktop

  nsDialogs::Show
FunctionEnd

Function SensorsClicked
  Pop $0
  ${NSD_GetState} $CbSensors $1
  ${If} $1 == ${BST_CHECKED}
    EnableWindow $CbDriver 1
  ${Else}
    ${NSD_Uncheck} $CbDriver
    EnableWindow $CbDriver 0
  ${EndIf}
FunctionEnd

Function OptionsLeave
  ${NSD_GetState} $CbStartup $DoStartup
  ${NSD_GetState} $CbSensors $DoSensors
  ${NSD_GetState} $CbDriver $DoDriver
  ${NSD_GetState} $CbDesktop $DoDesktop
FunctionEnd

Function PricePage
  !insertmacro MUI_HEADER_TEXT "Electricity price" "How should ${APPNAME} work out what your PC costs to run?"
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}

  ${NSD_CreateRadioButton} 0 0 100% 12u "Average price for my country (updated automatically)"
  Pop $RbLocation
  ${NSD_AddStyle} $RbLocation ${WS_GROUP}
  ${NSD_CreateLabel} 12u 13u 95% 18u "The official national household average (Eurostat) for the country set in Windows, including grid fees and taxes. Good if you don't know your tariff."
  Pop $0

  ${NSD_CreateRadioButton} 0 36u 100% 12u "Dynamic hourly tariff (e.g. Tibber, Ostrom)"
  Pop $RbDynamic
  ${NSD_CreateLabel} 12u 49u 95% 18u "The live exchange price for every hour or quarter hour, plus your fees. After installing, enter your fees in Settings > Electricity price."
  Pop $0

  ${NSD_CreateRadioButton} 0 72u 125u 12u "Fixed price from my contract:"
  Pop $RbManual
  ${NSD_CreateText} 128u 70u 46u 13u "$PriceValue"
  Pop $TxPrice
  ${NSD_OnChange} $TxPrice PriceTyped
  ${NSD_CreateDropList} 179u 70u 52u 80u ""
  Pop $DlCurrency
  ${NSD_CB_AddString} $DlCurrency "EUR"
  ${NSD_CB_AddString} $DlCurrency "USD"
  ${NSD_CB_AddString} $DlCurrency "GBP"
  ${NSD_CB_AddString} $DlCurrency "CHF"
  ${NSD_CB_AddString} $DlCurrency "PLN"
  ${NSD_CB_AddString} $DlCurrency "TRY"
  ${NSD_CB_AddString} $DlCurrency "IRR"
  ${NSD_CB_AddString} $DlCurrency "IRT"
  ${NSD_CB_AddString} $DlCurrency "AFN"
  ${NSD_CB_AddString} $DlCurrency "CAD"
  ${NSD_CB_AddString} $DlCurrency "AUD"
  ${NSD_CB_AddString} $DlCurrency "INR"
  ${NSD_CB_SelectString} $DlCurrency $Currency
  ${NSD_CreateLabel} 235u 72u 40u 12u "per kWh"
  Pop $0
  ${NSD_CreateLabel} 12u 87u 95% 26u "The price per kWh on your electricity bill, including tax, for example 0.32 EUR. IRT is the Iranian toman. Stepped (tiered) tariffs can be entered after installing."
  Pop $0

  ${NSD_CreateLabel} 0 116u 100% 12u "You can change this at any time in Settings > Electricity price."
  Pop $0

  ${If} $PriceMode == "dynamic"
    ${NSD_Check} $RbDynamic
  ${ElseIf} $PriceMode == "manual"
    ${NSD_Check} $RbManual
  ${Else}
    ${NSD_Check} $RbLocation
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function PriceTyped
  Pop $0
  ${NSD_Uncheck} $RbLocation
  ${NSD_Uncheck} $RbDynamic
  ${NSD_Check} $RbManual
FunctionEnd

Function PriceLeave
  ${NSD_GetText} $TxPrice $PriceValue
  ${NSD_GetText} $DlCurrency $Currency
  ${If} $Currency == ""
    StrCpy $Currency "EUR"
  ${EndIf}
  ${NSD_GetState} $RbDynamic $0
  ${NSD_GetState} $RbManual $1
  StrCpy $PriceMode "location"
  ${If} $0 == ${BST_CHECKED}
    StrCpy $PriceMode "dynamic"
  ${EndIf}
  ${If} $Currency != "EUR"
  ${AndIf} $1 != ${BST_CHECKED}
    MessageBox MB_ICONINFORMATION "Country averages and exchange prices exist only in euros. For $Currency, choose 'Fixed price from my contract' and enter your price."
    Abort
  ${EndIf}
  ${If} $1 == ${BST_CHECKED}
    StrCpy $PriceMode "manual"
    StrCpy $2 $PriceValue 1
    ${If} $PriceValue == ""
    ${OrIf} $2 == "-"
      MessageBox MB_ICONEXCLAMATION "Please enter your price per kWh, for example 0.32"
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

; Start the app without admin rights (the installer itself is elevated).
Function LaunchAsUser
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\${EXENAME}"'
FunctionEnd

Section "Install"
  SetRegView 64
  DetailPrint "Closing a running ${APPNAME}..."
  nsExec::Exec 'taskkill /IM "${EXENAME}" /F'
  Sleep 800

  SetOutPath "$INSTDIR"
  File /r "${APPDIR}\*.*"

  ; tells the app it was installed (no "start with Windows?" question on first run)
  FileOpen $0 "$INSTDIR\resources\installed-by-setup" w
  FileWrite $0 "${VERSION}"
  FileClose $0

  ; price choice from the installer page; the app applies it once
  FileOpen $0 "$INSTDIR\resources\install-options.json" w
  FileWrite $0 '{"priceMode":"$PriceMode","pricePerKWh":"$PriceValue","currency":"$Currency"}'
  FileClose $0

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "Publisher" "HUD Monitor"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoRepair" 1
  WriteRegDWORD HKLM "${UNINSTKEY}" "EstimatedSize" 360000

  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk" "$INSTDIR\Uninstall.exe"
  ; Windows shows notifications only for apps whose Start-menu shortcut carries their AppUserModelID.
  DetailPrint "Enabling Windows notifications..."
  ExecWait '"$INSTDIR\${EXENAME}" --set-shortcut-aumid "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk"'
  ${If} $DoDesktop == ${BST_CHECKED}
    CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  ${EndIf}

  ${If} $DoStartup == ${BST_CHECKED}
    DetailPrint "Adding ${APPNAME} to Windows startup apps"
    WriteRegStr HKCU "${RUNKEY}" "${RUNVALUE}" '"$INSTDIR\${EXENAME}"'
  ${Else}
    DeleteRegValue HKCU "${RUNKEY}" "${RUNVALUE}"
  ${EndIf}

  ${If} $DoSensors == ${BST_CHECKED}
    DetailPrint "Setting up LibreHardwareMonitor (this can take a minute)..."
    StrCpy $1 ""
    ${If} $DoDriver == ${BST_CHECKED}
      StrCpy $1 " -Driver"
    ${EndIf}
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\setup-sensors.ps1" -Mode install$1'
    Pop $0
    ${If} $0 != 0
      DetailPrint "Sensor setup did not finish (code $0). You can run it later: tray menu > Set up CPU temperature sensors."
    ${EndIf}
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetRegView 64
  nsExec::Exec 'taskkill /IM "${EXENAME}" /F'
  Sleep 800
  ; Offer to remove what the sensor setup installed (only things it installed itself, not ones you had before).
  StrCpy $1 ""
  SetShellVarContext all
  IfFileExists "$APPDATA\HUD Monitor\installed-components.json" 0 +3
    MessageBox MB_YESNO|MB_ICONQUESTION "Also remove LibreHardwareMonitor and the PawnIO driver that HUD Monitor installed?$\r$\n$\r$\nOnly components that HUD Monitor installed itself are removed." /SD IDYES IDNO +2
    StrCpy $1 " -RemoveComponents"
  SetShellVarContext current
  IfFileExists "$INSTDIR\resources\setup-sensors.ps1" 0 +2
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\setup-sensors.ps1" -Mode uninstall$1'
  DeleteRegValue HKCU "${RUNKEY}" "${RUNVALUE}"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APPNAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTKEY}"
  ; settings and energy history stay in %APPDATA%\HUD Monitor
SectionEnd
