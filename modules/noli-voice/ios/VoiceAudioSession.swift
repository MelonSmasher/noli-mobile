import AVFoundation

/// The app's audio session while dictation records.
///
/// Recording needs `playAndRecord`; the radio (noli-radio) plays in `playback`
/// and keeps playing through it, ducked to 20 % by JavaScript, so the category
/// is changed, not the session replaced. Other apps' audio is ducked while
/// recording. Afterwards the previous category, mode and options come back,
/// and the session is deactivated (letting other apps return to full volume)
/// unless the radio still plays, which deactivating would stop.
enum VoiceAudioSession {
    struct Saved: Equatable {
        let category: AVAudioSession.Category
        let mode: AVAudioSession.Mode
        let options: AVAudioSession.CategoryOptions
    }

    /// The configuration recording uses: the speaker rather than the earpiece,
    /// Bluetooth A2DP output kept, other apps ducked (duckOthers also mixes).
    static let recordingCategory = AVAudioSession.Category.playAndRecord
    static let recordingMode = AVAudioSession.Mode.default
    static let recordingOptions: AVAudioSession.CategoryOptions = [
        .duckOthers, .defaultToSpeaker, .allowBluetoothA2DP
    ]

    static func begin(_ session: AVAudioSession = .sharedInstance()) throws -> Saved {
        let saved = Saved(category: session.category, mode: session.mode, options: session.categoryOptions)
        try session.setCategory(recordingCategory, mode: recordingMode, options: recordingOptions)
        try session.setActive(true)
        return saved
    }

    /// The radio's configuration (noli-radio `RadioPlayer.activateSession`).
    static let radioCategory = AVAudioSession.Category.playback

    /// Restores `saved`, or the radio's category when the radio plays
    /// (`keepActive`): a radio started during dictation left its category to
    /// this (it does not replace playAndRecord while dictation records), and
    /// needs playback, not whatever was saved before it started. Deactivates
    /// the session unless the radio plays.
    static func end(_ saved: Saved, keepActive: Bool, session: AVAudioSession = .sharedInstance()) {
        let restore = keepActive ? Saved(category: radioCategory, mode: .default, options: []) : saved
        do {
            try session.setCategory(restore.category, mode: restore.mode, options: restore.options)
        } catch {
            voiceLog.error("audio session restore: \(error.localizedDescription, privacy: .public)")
        }
        guard !keepActive else { return }
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            voiceLog.error("audio session deactivate: \(error.localizedDescription, privacy: .public)")
        }
    }
}
