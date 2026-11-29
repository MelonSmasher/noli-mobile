import ExpoModulesCore
import QuartzCore

/// Development and preview builds only: counts the frames the
/// main thread's display link fires, independent of React and Reanimated. A
/// frame the main thread was too busy (or blocked) to present shows up as a
/// gap of more than one refresh interval.
final class FrameCounter: NSObject {
  private var link: CADisplayLink?
  private var frames = 0
  private var missed = 0
  private var longestGap: CFTimeInterval = 0
  private var last: CFTimeInterval = 0
  private var started: CFTimeInterval = 0

  func start() {
    stop()
    frames = 0
    missed = 0
    longestGap = 0
    last = 0
    started = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = link.timestamp
    if last > 0 {
      let gap = now - last
      longestGap = max(longestGap, gap)
      let interval = link.duration > 0 ? link.duration : 1.0 / 60.0
      missed += max(0, Int((gap / interval).rounded()) - 1)
    }
    last = now
    frames += 1
  }

  /// Frames presented, frames missed and the longest gap (ms) since `start`, then restarts the window.
  func sample() -> [String: Double] {
    let elapsed = CACurrentMediaTime() - started
    let result: [String: Double] = [
      "frames": Double(frames),
      "missed": Double(missed),
      "longestGapMs": longestGap * 1000,
      "seconds": elapsed
    ]
    frames = 0
    missed = 0
    longestGap = 0
    started = CACurrentMediaTime()
    return result
  }

  func stop() {
    link?.invalidate()
    link = nil
  }
}

public final class NoliFrameMeterModule: Module {
  private let counter = FrameCounter()

  public func definition() -> ModuleDefinition {
    Name("NoliFrameMeter")

    Function("start") {
      DispatchQueue.main.async { self.counter.start() }
    }

    AsyncFunction("sample") { () -> [String: Double] in
      self.counter.sample()
    }.runOnQueue(.main)

    Function("stop") {
      DispatchQueue.main.async { self.counter.stop() }
    }

    OnDestroy {
      DispatchQueue.main.async { self.counter.stop() }
    }
  }
}
