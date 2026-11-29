# Agent Office Remote: Privacy Policy

Last updated: 2026-11-29

Agent Office Remote is the iPhone companion of the Agent Office desktop app. This page describes what the iOS app does with data. It is based on the source code in the `ios/` folder of this repository.

## Summary

- We do not collect any data. There is no account, no server of ours and no analytics.
- The app contains no advertising, no tracking and no third-party analytics or crash-reporting SDKs.
- The only network path is an encrypted peer-to-peer link between your iPhone and your own computer running Agent Office.

## Network

After you pair, the app connects directly to your own computer over a peer-to-peer link (Hyperswarm / HyperDHT). The content of this link (projects, sessions, messages, approvals) is end-to-end encrypted between your iPhone and your computer. It is never sent to us or to any server we operate, because we do not operate one.

To find your computer, the link uses the public HyperDHT network. As with any internet connection, other participants of that network, such as bootstrap nodes, can technically see your IP address and connection metadata. They cannot read the encrypted content. We do not receive or store this information.

## Camera

The camera is used only to scan the pairing QR code shown in Agent Office on your computer. Images are processed on the device to read the code and are not stored or sent anywhere.

## Microphone and speech recognition

The microphone and Apple's Speech framework are used only when you tap the dictation button to dictate a message instead of typing it. The app asks for permission the first time. Nothing is recorded unless you start dictation, and audio is not saved by the app.

The app asks Apple's speech recognizer to work on the device (on-device recognition) whenever your dictation language supports it. If on-device recognition is not available for your language, or it returns nothing, the app falls back to Apple's standard speech recognition, which can send the audio to Apple's servers. That processing is done by Apple under Apple's own privacy policy; we never receive the audio. The recognized text is placed in the message box, and it only leaves your phone if you send it to your own computer through the encrypted link.

## Data stored on your iPhone

- Pairing information (the identity of your computer and the keys needed to talk to it) is stored in the iOS Keychain on your device.
- A few preferences, such as the dictation language and which items you dismissed, are stored locally in the app's settings.
- Unpairing from the Settings tab removes the stored pairing. Deleting the app removes all data the app stored.

## Demo mode

"Try the demo" shows a built-in sample office with fake data. It makes no network connection and uses no real data.

## Children

The app does not knowingly collect any personal information from anyone, including children.

## Changes

If this policy changes, the updated version is published at this address with a new date.

## Contact

Questions or concerns: open an issue at https://github.com/isisever/agent-office/issues
