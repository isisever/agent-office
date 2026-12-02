; Windows Defender Firewall rule for Agent Office's peer-to-peer link (HyperDHT/UDP).
; Without a rule, the first UDP listen pops the firewall prompt and P2P blocks until the user answers it.
; electron-builder includes this file through package.json build.nsis.include; it calls customInstall and
; customUnInstall. The rule name is fixed so every update is delete-then-add (idempotent).
;
; Profiles: private and domain only. A hole-punching client needs no unsolicited inbound traffic: replies to its own
; outbound UDP pass the stateful firewall on any profile, and the rule only lets direct inbound peers in on trusted
; networks. Public networks (cafes, hotels) are deliberately not opened.
;
; Adding a rule needs an elevated token. The installer is per-user (perMachine: false) and normally not elevated:
; then this is skipped with a log line, and the app falls back to the normal Windows prompt on the first P2P use.

!macro agentOfficeFirewallDelete
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Agent Office P2P"'
  Pop $R0
!macroend

!macro customInstall
  System::Call 'shell32::IsUserAnAdmin()i.r0'
  ${If} $0 == 1
    !insertmacro agentOfficeFirewallDelete
    nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Agent Office P2P" dir=in action=allow program="$INSTDIR\Agent Office.exe" enable=yes profile=private,domain protocol=UDP'
    Pop $R0
    DetailPrint "Firewall: Agent Office P2P rule added (netsh exit code $R0)"
  ${Else}
    DetailPrint "Firewall: installer is not elevated, skipping the Agent Office P2P rule (Windows will ask on first use)"
  ${EndIf}
!macroend

!macro customUnInstall
  System::Call 'shell32::IsUserAnAdmin()i.r0'
  ${If} $0 == 1
    !insertmacro agentOfficeFirewallDelete
    DetailPrint "Firewall: Agent Office P2P rule removed (netsh exit code $R0)"
  ${Else}
    DetailPrint "Firewall: uninstaller is not elevated, leaving any Agent Office P2P rule in place"
  ${EndIf}
!macroend
