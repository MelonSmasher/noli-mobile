import AVFoundation
import os
import Speech

let voiceLog = Logger(subsystem: "codes.noli.mobile", category: "NoliVoice")

/// What the Speech framework offers on this phone, and the two permissions
/// dictation needs. Creates recognizers only to ask about their languages;
/// no audio is touched.
enum VoiceSupport {
    /// `modules/noli-voice/index.ts` `VoiceSupport`.
    static func describe() -> [String: Any] {
        let current = Locale.current
        let languages = SFSpeechRecognizer.supportedLocales()
            .map { locale -> [String: Any] in
                let tag = locale.identifier(.bcp47)
                // supportsOnDeviceRecognition is true once the language's
                // on-device model is on the phone (it comes with Siri and
                // keyboard dictation languages); the app never downloads one.
                let onDevice = SFSpeechRecognizer(locale: locale)?.supportsOnDeviceRecognition ?? false
                return [
                    "tag": tag,
                    "name": current.localizedString(forIdentifier: locale.identifier) ?? tag,
                    "onDevice": onDevice ? "installed" : "none",
                    // Every listed language can be recognized by Apple's servers.
                    "network": true
                ]
            }
            .sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
        return [
            "available": !languages.isEmpty,
            "systemLanguage": current.identifier(.bcp47),
            "languages": languages
        ]
    }

    static func microphone() -> String {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        case .undetermined: return "undetermined"
        @unknown default: return "denied"
        }
    }

    static func speech() -> String {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: return "granted"
        case .notDetermined: return "undetermined"
        case .denied, .restricted: return "denied"
        @unknown default: return "denied"
        }
    }

    /// `modules/noli-voice/index.ts` `VoicePermissions`.
    static func permissions() -> [String: Any] {
        let microphone = microphone()
        let speech = speech()
        let denied = microphone == "denied" || speech == "denied"
        return ["microphone": microphone, "speech": speech, "canAskAgain": !denied]
    }

    static var granted: Bool {
        microphone() == "granted" && speech() == "granted"
    }

    /// Shows whichever system prompts are still undecided, microphone first.
    static func request() async -> [String: Any] {
        if microphone() == "undetermined" {
            _ = await AVAudioApplication.requestRecordPermission()
        }
        if microphone() == "granted" && speech() == "undetermined" {
            await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { _ in continuation.resume() }
            }
        }
        return permissions()
    }
}
