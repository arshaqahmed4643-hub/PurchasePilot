!include "nsDialogs.nsh"

!ifndef BUILD_UNINSTALLER
  Var ppDesktopCheckbox
  Var ppDesktopChoice
  Var ppOwnedShortcut
  Var ppShortcutScope
!endif

!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customPageAfterChangeDir
  Function ReadDesktopPreference
    StrCpy $ppDesktopChoice ${BST_UNCHECKED}
    StrCpy $ppShortcutScope $installMode
    ReadRegStr $ppOwnedShortcut SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "PurchasePilotDesktopShortcut"
    ${If} $ppOwnedShortcut == "1"
    ${AndIf} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
      StrCpy $ppDesktopChoice ${BST_CHECKED}
    ${EndIf}
  FunctionEnd

  Function ShowShortcutOptions
    ${If} $ppShortcutScope != $installMode
      Call ReadDesktopPreference
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose where to launch PurchasePilot."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 22u "PurchasePilot will be available from the Start menu."
    Pop $0
    ${NSD_CreateCheckbox} 0 28u 100% 14u "Create a desktop shortcut"
    Pop $ppDesktopCheckbox
    ${NSD_SetState} $ppDesktopCheckbox $ppDesktopChoice
    nsDialogs::Show
  FunctionEnd

  Function SaveShortcutOptions
    ${NSD_GetState} $ppDesktopCheckbox $ppDesktopChoice
  FunctionEnd
  Page custom ShowShortcutOptions SaveShortcutOptions
!macroend

!macro customInit
  Call ReadDesktopPreference
!macroend

!macro customInstall
  ${If} $ppDesktopChoice == ${BST_CHECKED}
    ${If} $ppOwnedShortcut == "1"
    ${OrIfNot} ${FileExists} "$newDesktopLink"
      ClearErrors
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ${IfNot} ${Errors}
        WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "PurchasePilotDesktopShortcut" "1"
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${EndIf}
    ${EndIf}
  ${ElseIf} $ppOwnedShortcut == "1"
    WinShell::UninstShortcut "$newDesktopLink"
    Delete "$newDesktopLink"
    DeleteRegValue SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "PurchasePilotDesktopShortcut"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isKeepShortcuts}
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "PurchasePilotDesktopShortcut"
    ${If} $0 == "1"
      WinShell::UninstShortcut "$oldDesktopLink"
      Delete "$oldDesktopLink"
    ${EndIf}
  ${EndIf}
!macroend
