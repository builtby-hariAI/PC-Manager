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
    private let sampler = SensorSampler(intervalSec: SensorHub.fastInterval)
    private let light = LightSampler()
    private var cachedTemp: Double? = nil
    private let queue = DispatchQueue(label: "app.pcmanager.sensors", qos: .utility)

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
        popoverVisible = visible
        reschedule(sampleNow: visible)
    }

    func setWindowVisible(_ visible: Bool) {
        guard windowVisible != visible else { return }
        windowVisible = visible
        reschedule(sampleNow: visible)
    }

    @objc private func willSleep() {
        asleep = true
        timer?.cancel()
        timer = nil
    }

    @objc private func didWake() {
        asleep = false
        reschedule(sampleNow: true)
    }

    /// A DispatchSourceTimer with generous leeway lets the system coalesce wake-ups (the hidden menu-bar tick is not time critical).
    private func reschedule(sampleNow: Bool) {
        timer?.cancel()
        timer = nil
        if asleep { return }
        let interval = currentInterval
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + interval, repeating: interval, leeway: .milliseconds(Int(interval * (isVisible ? 200 : 1000))))
        t.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.tick() }
        }
        t.resume()
        timer = t
        if sampleNow { tick() }
    }

    private func tick() {
        guard !inFlight else { return }
        inFlight = true
        if isVisible {
            let sampler = self.sampler
            queue.async { [weak self] in
                let sample = sampler.sample()
                Task { @MainActor in self?.receive(sample) }
            }
        } else {
            let light = self.light, temp = cachedTemp
            queue.async { [weak self] in
                let sample = light.sample(cachedTemp: temp)
                Task { @MainActor in self?.receiveLight(sample) }
            }
        }
    }

    private func receiveLight(_ s: LiveSample) {
        inFlight = false
        menuSample = s
    }

    private func receive(_ s: LiveSample) {
        inFlight = false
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
