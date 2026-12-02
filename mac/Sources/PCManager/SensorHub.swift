// Built by Hari - MIT License
// Polls the sensor library. While the popover or the window is visible: the FULL collector every 2 s. Otherwise only a
// lightweight reader (CPU ticks + VM stats, last known temperature) every 10 s that feeds the menu bar text; the full collector
// (SMC, HID, IOReport, GPU, battery, volumes) never runs while hidden. Sampling runs on a background queue.

import Foundation
import AppKit
import PCMSensors

struct HistoryPoint: Identifiable {
    let id: Int
    let date: Date
    let cpu: Double?
    let ram: Double?
    let temp: Double?
    let netDown: Double?
    let netUp: Double?
}

@MainActor
final class SensorHub: ObservableObject {
    static let shared = SensorHub()

    static let fastInterval: TimeInterval = 2
    static let slowInterval: TimeInterval = 10
    static let historyLimit = 150

    @Published private(set) var latest: LiveSample? = nil
    @Published private(set) var history: [HistoryPoint] = []
    /// What the menu bar shows: the full sample when visible, the light one when hidden.
    @Published private(set) var menuSample: LiveSample? = nil

    private var popoverVisible = false
    private var windowVisible = false
    private var timer: DispatchSourceTimer? = nil
    private var inFlight = false
    private var counter = 0
    private var asleep = false
    /// The mode (visible or hidden) whose sampler last ran. The samplers measure deltas since their own previous call,
    /// so after a mode switch or sleep the newly active one is primed once and that first result is dropped.
    private var primedMode: Bool? = nil
    /// Bumped on sleep, wake and visibility switches so a sample that was running across one is never published.
    private var generation = 0
    private var cachedTemp: Double? = nil

    /// Takes one full sample (SMC, HID, IOReport...). Blocking; called off the main thread.
    typealias FullSample = @Sendable () -> LiveSample
    /// Takes one light sample, given the last known temperature. Blocking; called off the main thread.
    typealias LightSample = @Sendable (Double?) -> LiveSample
    /// Runs a sample in the background and hands the result back on the main actor.
    typealias Runner = (@escaping @Sendable () -> LiveSample, @escaping @MainActor (LiveSample) -> Void) -> Void
    /// Calls back on the main actor after a delay.
    typealias After = (TimeInterval, @escaping @MainActor () -> Void) -> Void

    private let fullSample: FullSample
    private let lightSample: LightSample
    private let run: Runner
    private let after: After

    init(fullSample: FullSample? = nil, lightSample: LightSample? = nil, run: Runner? = nil, after: After? = nil) {
        let sampler = SensorSampler(intervalSec: SensorHub.fastInterval)
        let light = LightSampler()
        self.fullSample = fullSample ?? { sampler.sample() }
        self.lightSample = lightSample ?? { light.sample(cachedTemp: $0) }
        let queue = DispatchQueue(label: "app.pcmanager.sensors", qos: .utility)
        self.run = run ?? { job, done in
            queue.async {
                let sample = job()
                Task { @MainActor in done(sample) }
            }
        }
        self.after = after ?? { delay, body in
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { MainActor.assumeIsolated { body() } }
        }
    }

    var isVisible: Bool { return popoverVisible || windowVisible }
    var currentInterval: TimeInterval { return isVisible ? SensorHub.fastInterval : SensorHub.slowInterval }

    func start() {
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
        center.addObserver(self, selector: #selector(didWake), name: NSWorkspace.didWakeNotification, object: nil)
        reschedule(sampleNow: true)
    }

    func setPopoverVisible(_ visible: Bool) {
        guard popoverVisible != visible else { return }
        let was = isVisible
        popoverVisible = visible
        if isVisible != was { generation += 1 }
        reschedule(sampleNow: isVisible != was)
    }

    func setWindowVisible(_ visible: Bool) {
        guard windowVisible != visible else { return }
        let was = isVisible
        windowVisible = visible
        if isVisible != was { generation += 1 }
        reschedule(sampleNow: isVisible != was)
    }

    @objc func willSleep() {
        asleep = true
        generation += 1
        timer?.cancel()
        timer = nil
    }

    @objc func didWake() {
        asleep = false
        generation += 1
        primedMode = nil
        reschedule(sampleNow: true)
    }

    /// A DispatchSourceTimer with generous leeway lets the system coalesce wake-ups (the hidden menu-bar tick is not time critical).
    private func reschedule(sampleNow: Bool) {
        timer?.cancel()
        timer = nil
        if asleep { return }
        let interval = currentInterval
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + interval, repeating: interval, leeway: isVisible ? .milliseconds(Int(interval * 200)) : .seconds(1))
        t.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.tick() }
        }
        t.resume()
        timer = t
        if sampleNow { tick() }
    }

    private func tick() {
        guard !asleep, !inFlight else { return }
        inFlight = true
        let mode = isVisible, gen = generation, prime = primedMode != mode
        primedMode = mode
        let full = fullSample, light = lightSample, temp = cachedTemp
        // Priming gives the mode's sampler a fresh baseline; that first result spans the idle time and is dropped.
        run({ mode ? full() : light(temp) }) { [weak self] sample in
            self?.complete(sample, mode: mode, generation: gen, primed: prime)
        }
    }

    /// Publishes a finished sample unless sleep, wake or a visibility switch happened while it ran.
    private func complete(_ s: LiveSample, mode: Bool, generation gen: Int, primed: Bool) {
        inFlight = false
        if gen != generation {
            primedMode = nil
            tick()                        // prime the current mode now (no-op while asleep)
            return
        }
        if primed {
            // Fetch the first real reading soon instead of waiting a whole (possibly 10 s) interval.
            after(1) { [weak self] in self?.tick() }
            return
        }
        if mode { receive(s) } else { menuSample = s }
    }

    private func receive(_ s: LiveSample) {
        latest = s
        menuSample = s
        if let t = s.cpuTemp ?? s.gpuTemp { cachedTemp = t }
        counter += 1
        history.append(HistoryPoint(id: counter, date: s.date, cpu: s.cpuLoad, ram: s.ramLoadPct,
                                    temp: s.cpuTemp ?? s.gpuTemp, netDown: s.netDownBps, netUp: s.netUpBps))
        if history.count > SensorHub.historyLimit {
            history.removeFirst(history.count - SensorHub.historyLimit)
        }
    }
}
