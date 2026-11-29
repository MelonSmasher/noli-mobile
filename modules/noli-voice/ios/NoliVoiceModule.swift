import ExpoModulesCore

/// `start` options (`modules/noli-voice/index.ts` `VoiceStartOptions`).
struct StartOptions: Record {
    @Field var language: String = ""
    @Field var onDevice: Bool = true
    @Field var maxMs: Int = 120_000
    @Field var keepSessionActive: Bool = false
}

/// `NoliVoice`: the Speech framework for the composer. Nothing
/// is created until JavaScript calls: `support` creates recognizers only to
/// read their languages; `start` creates the audio engine, the recognizer and
/// its request. One recording at a time, process-wide; a JavaScript reload
/// cancels it.
public final class NoliVoiceModule: Module {
    private static var nextSession = 0

    public func definition() -> ModuleDefinition {
        Name("NoliVoice")

        Events("onTranscript", "onLevel", "onEnd")

        OnDestroy {
            DispatchQueue.main.async {
                MainActor.assumeIsolated { VoiceSession.current?.cancel() }
            }
        }

        AsyncFunction("support") { () -> [String: Any] in
            VoiceSupport.describe()
        }

        AsyncFunction("permissions") { () -> [String: Any] in
            VoiceSupport.permissions()
        }

        // A promise, not a Swift `async` body: Expo holds the app context
        // until such a body returns, so a reload while the microphone or
        // speech prompt is up would keep the old context and its modules
        // alive.
        AsyncFunction("requestPermissions") { (promise: Promise) in
            Task {
                let answer = await VoiceSupport.request()
                promise.resolve(answer)
            }
        }

        AsyncFunction("start") { (options: StartOptions, promise: Promise) in
            MainActor.assumeIsolated { self.start(options, promise: promise) }
        }.runOnQueue(.main)

        Function("stop") { (session: Int) in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let current = VoiceSession.current, current.id == session else { return }
                    current.finish(.stopped)
                }
            }
        }

        Function("cancel") { (session: Int) in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let current = VoiceSession.current, current.id == session else { return }
                    current.cancel()
                }
            }
        }

        Function("setKeepSessionActive") { (keep: Bool) in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { VoiceSession.current?.keepSessionActive = keep }
            }
        }
    }

    @MainActor
    private func start(_ options: StartOptions, promise: Promise) {
        guard VoiceSession.current == nil else {
            promise.reject("busy", "A dictation is already running.")
            return
        }
        guard VoiceSupport.granted else {
            promise.reject("permission", "Microphone or speech recognition access is not granted.")
            return
        }
        Self.nextSession += 1
        let id = Self.nextSession
        let events = VoiceSession.Events(
            transcript: { [weak self] text, final in
                self?.sendEvent("onTranscript", ["session": id, "text": text, "final": final])
            },
            level: { [weak self] level in
                self?.sendEvent("onLevel", ["session": id, "level": level])
            },
            end: { [weak self] reason, code, message in
                let body: [String: Any?] = ["session": id, "reason": reason.rawValue, "code": code, "message": message]
                self?.sendEvent("onEnd", body as [String: Any])
            }
        )
        do {
            let recognizer = try VoiceSession.recognizer(language: options.language, onDevice: options.onDevice)
            let session = VoiceSession(
                id: id,
                recognizer: recognizer,
                onDevice: VoiceSession.requiresOnDevice(requested: options.onDevice, recognizer: recognizer),
                source: MicrophoneSource(),
                managesAudioSession: true,
                keepSessionActive: options.keepSessionActive,
                events: events
            )
            VoiceSession.current = session
            do {
                try session.start(maxMs: options.maxMs)
            } catch {
                VoiceSession.current = nil
                throw error
            }
            promise.resolve(id)
        } catch let error as VoiceStartError {
            promise.reject(error.code, error.message)
        } catch {
            promise.reject("recognizer", error.localizedDescription)
        }
    }
}
