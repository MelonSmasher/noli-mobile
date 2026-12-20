import ExpoModulesCore

/// A station from JavaScript (`modules/noli-radio/index.ts` `NativeStation`).
struct StationRecord: Record {
    @Field var id: String = ""
    @Field var name: String = ""
    @Field var url: String = ""
    @Field var provider: String?

    var station: RadioStation? {
        guard !id.isEmpty, !name.isEmpty, let parsed = URL(string: url) else { return nil }
        return RadioStation(id: id, name: name, url: parsed, provider: provider)
    }
}

/// The JavaScript view of `RadioPlayer.shared`. Controls hop to the main
/// thread; `state` and `readSamples` read thread-safe copies synchronously.
public final class NoliRadioModule: Module {
    private var observer: UUID?

    static func encode(_ state: RadioState) -> [String: Any?] {
        [
            "status": state.status.rawValue,
            "station": state.station.map { station -> [String: Any?] in
                [
                    "id": station.id,
                    "name": station.name,
                    "url": station.url.absoluteString,
                    "provider": station.provider
                ]
            },
            "error": state.error,
            "tapError": state.tapError
        ]
    }

    /// Runs `body` on the main thread with the player, attaching this module's
    /// event observer the first time.
    private func onMain(_ body: @escaping @MainActor (RadioPlayer) -> Void) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                let player = RadioPlayer.shared
                self.attach(player)
                body(player)
            }
        }
    }

    @MainActor
    private func attach(_ player: RadioPlayer) {
        guard observer == nil else { return }
        observer = player.addObserver(
            state: { [weak self] state, reason in
                var body = Self.encode(state)
                body["reason"] = reason.rawValue
                self?.sendEvent("onState", body as [String: Any])
            },
            route: { [weak self] reason, output in
                self?.sendEvent("onRoute", ["reason": reason, "output": output])
            }
        )
    }

    public func definition() -> ModuleDefinition {
        Name("NoliRadio")

        Events("onState", "onRoute")

        // Nothing on create: the player, its audio session observers and remote
        // commands come into being on the first call, which JavaScript makes only
        // once the user has turned the radio on.
        OnDestroy {
            guard let token = self.observer else { return }
            DispatchQueue.main.async {
                MainActor.assumeIsolated { RadioPlayer.shared.removeObserver(token) }
            }
        }

        Function("play") { (station: StationRecord, queue: [StationRecord], gain: Double) in
            guard let target = station.station else { return }
            let stations = queue.compactMap(\.station)
            self.onMain { $0.play(target, queue: stations, gain: Float(gain)) }
        }

        Function("pause") { self.onMain { $0.pause() } }
        Function("resume") { self.onMain { $0.resume() } }
        Function("stop") { self.onMain { $0.stop() } }
        Function("disable") { self.onMain { $0.disable() } }
        Function("next") { self.onMain { $0.next() } }

        Function("setQueue") { (queue: [StationRecord]) in
            let stations = queue.compactMap(\.station)
            self.onMain { $0.setQueue(stations) }
        }

        Function("setGain") { (gain: Double) in
            self.onMain { $0.setGain(Float(gain)) }
        }

        Function("setTrack") { (title: String?, artist: String?) in
            self.onMain { $0.setTrack(title: title, artist: artist) }
        }

        Function("setSampling") { (enabled: Bool) in
            self.onMain { $0.setSampling(enabled) }
        }

        Function("readSamples") { (count: Int) -> [String: Any]? in
            guard let read = RadioPlayer.shared.samples.read(count: max(0, min(count, RadioSamples.capacity)))
            else { return nil }
            return ["samples": read.samples.map(Double.init), "rate": read.rate, "ageMs": read.ageMs]
        }

        Function("state") { () -> [String: Any?] in
            // Attaches the observer too, so a reloaded runtime hears later changes.
            self.onMain { _ in }
            return Self.encode(RadioPlayer.shared.state)
        }

        // Dictation shares the app's audio session with the radio on iOS; only
        // Android's recognizer service takes audio focus.
        // iOS shares one audio session: there is no focus to hold or yield.
        Function("setDictationHold") { (_: Bool, _: Bool?) in }

        Function("setDiagnostics") { (heartbeat: Bool, failTap: Bool) in
            self.onMain { $0.setDiagnostics(heartbeat: heartbeat, failTap: failTap) }
        }
    }
}
